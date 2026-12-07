/**
 * Audits a list of sites with the CLI and keeps one dated result per site, so history builds up week after week.
 *
 *   npx tsx scripts/batch-audit.ts --list sites.csv [--out data] [--date 2026-12-07] [--max-pages 500] [--parallel 2] [--no-simulate]
 *
 * sites.csv (one site per line, `#` starts a comment):
 *   domain,tier
 *   stripe.com,giant
 *   resend.com,small
 *
 * Output: <out>/<date>/<domain>.json.gz (one record per site) and <out>/<date>/index.csv (one row per site).
 * Re-running the same date skips sites that already have a record, so an interrupted run can be resumed.
 *
 * Rules this runner follows (they are choices, see docs/history-data.md):
 *  - Each site is audited by the CLI with --respect-robots: pages that robots.txt disallows for our crawler
 *    (ZyntloxAudit) are not requested; their count is stored. A site that disallows our crawler entirely is
 *    recorded as "blocked_by_robots", and that is data too.
 *  - Simulated crawler requests (one request per AI crawler, with that crawler's user agent) are ON, because
 *    they show which bots a site really blocks. --no-simulate switches them off.
 *  - One CLI process per site, so memory is released after each site.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { join, resolve } from "node:path";

export const TIERS = ["giant", "medium", "small"] as const;
export type Tier = (typeof TIERS)[number];

export interface SiteEntry { domain: string; tier: Tier }

export function parseSiteList(text: string): { sites: SiteEntry[]; errors: string[] } {
  const sites: SiteEntry[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/#.*/, "").trim();
    if (!line || /^domain\s*,\s*tier$/i.test(line)) return;
    const [d, t, ...rest] = line.split(",").map((x) => x.trim());
    const domain = (d ?? "").toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    const tier = (t ?? "").toLowerCase();
    if (rest.length || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(domain)) return void errors.push(`line ${i + 1}: "${raw.trim()}" is not "domain,tier"`);
    if (!(TIERS as readonly string[]).includes(tier)) return void errors.push(`line ${i + 1}: tier "${t ?? ""}" must be one of ${TIERS.join(", ")}`);
    if (seen.has(domain)) return void errors.push(`line ${i + 1}: ${domain} is listed twice`);
    seen.add(domain);
    sites.push({ domain, tier: tier as Tier });
  });
  return { sites, errors };
}

export type Status = "ok" | "blocked_by_robots" | "robots_unavailable" | "unreachable" | "error";

export interface SiteRecord {
  domain: string;
  tier: Tier;
  date: string;
  status: Status;
  exitCode: number | null;
  durationMs: number;
  error?: string;
  /** The CLI's JSON, without the bulky crawl dump. */
  result?: Record<string, unknown>;
}

/** Turns what the CLI printed (or failed to print) into one record. */
export function buildRecord(site: SiteEntry, date: string, run: { code: number | null; stdout: string; stderr: string; durationMs: number }): SiteRecord {
  const base = { domain: site.domain, tier: site.tier, date, exitCode: run.code, durationMs: run.durationMs };
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(run.stdout) as Record<string, unknown>;
  } catch {
    json = null;
  }
  if (json && json.blockedByRobots) return { ...base, status: "blocked_by_robots", error: String(json.error ?? ""), result: { blockedByRobots: json.blockedByRobots, formulaVersion: json.formulaVersion } };
  if (json && typeof json.score === "number") {
    const { crawl: _crawl, ...rest } = json;
    return { ...base, status: "ok", result: rest };
  }
  const msg = (run.stderr || run.stdout).trim().split("\n").slice(-3).join(" ").slice(0, 400);
  return { ...base, status: run.code === 2 ? "unreachable" : "error", error: msg || `exit code ${run.code}` };
}

export const INDEX_HEADER = "domain,tier,status,score,crawler_access,entity_graph,machine_context,citability,pages_tested,skipped_by_robots,bots_blocked_by_robots,bots_blocked_by_server,seconds";

export function indexRow(r: SiteRecord): string {
  const res = (r.result ?? {}) as { score?: number; categories?: { key?: string; label?: string; score?: number | null }[]; pagesTested?: number; skippedByRobots?: number | null; crawlerProbes?: { token?: string; robots?: { state?: string }; status?: string }[] | null };
  const cat = (needle: string) => {
    const c = (res.categories ?? []).find((x) => `${x.label ?? ""}`.toLowerCase().includes(needle));
    return c?.score === undefined || c.score === null ? "" : String(Math.round(c.score));
  };
  const probes = res.crawlerProbes ?? [];
  // Which bots the site really refuses: named in robots.txt, or answered differently by its server/CDN (needs the simulated requests).
  const names = (f: (p: (typeof probes)[number]) => boolean) => probes.filter(f).map((p) => p.token ?? "").filter(Boolean).join(";");
  return [r.domain, r.tier, r.status, res.score ?? "", cat("crawler"), cat("entity"), cat("machine"), cat("citab"), res.pagesTested ?? "", res.skippedByRobots ?? "", names((p) => p.robots?.state === "blocked"), names((p) => p.status === "Blocked by server/CDN"), Math.round(r.durationMs / 1000)].join(",");
}

export interface BatchOptions { list: string; out: string; date: string; maxPages: number; parallel: number; simulate: boolean }

export function parseBatchArgs(argv: string[], today = new Date().toISOString().slice(0, 10)): BatchOptions | { error: string } {
  const o: BatchOptions = { list: "", out: "data", date: today, maxPages: 500, parallel: 2, simulate: true };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    const next = () => argv[++i] ?? "";
    if (t === "--list") o.list = next();
    else if (t === "--out") o.out = next();
    else if (t === "--date") o.date = next();
    else if (t === "--no-simulate") o.simulate = false;
    else if (t === "--max-pages") {
      const n = Number(next());
      if (!Number.isInteger(n) || n < 1 || n > 10_000) return { error: "--max-pages needs a whole number from 1 to 10000." };
      o.maxPages = n;
    } else if (t === "--parallel") {
      const n = Number(next());
      if (!Number.isInteger(n) || n < 1 || n > 8) return { error: "--parallel needs a whole number from 1 to 8." };
      o.parallel = n;
    } else return { error: `Unknown option ${t}.` };
  }
  if (!o.list) return { error: "--list <file> is required (lines of: domain,tier)." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date)) return { error: "--date must look like 2026-12-07." };
  return o;
}

export type Runner = (site: SiteEntry, o: BatchOptions) => Promise<{ code: number | null; stdout: string; stderr: string; durationMs: number }>;

const SITE_TIMEOUT_MS = 60 * 60_000;

export const cliRunner: Runner = (site, o) =>
  new Promise((done) => {
    const started = Date.now();
    const args = ["--import", "tsx", resolve("packages/zyntlox-audit/src/bin.ts"), `https://${site.domain}`, "--json", "--max-pages", String(o.maxPages), "--respect-robots", ...(o.simulate ? [] : ["--no-simulate"])];
    const p = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => p.kill("SIGKILL"), SITE_TIMEOUT_MS);
    p.on("close", (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr, durationMs: Date.now() - started });
    });
    p.on("error", (e) => {
      clearTimeout(timer);
      done({ code: null, stdout, stderr: String(e), durationMs: Date.now() - started });
    });
  });

export async function runBatch(sites: SiteEntry[], o: BatchOptions, runner: Runner = cliRunner, log: (s: string) => void = console.log): Promise<SiteRecord[]> {
  const dir = join(resolve(o.out), o.date);
  mkdirSync(dir, { recursive: true });
  const indexPath = join(dir, "index.csv");
  if (!existsSync(indexPath)) writeFileSync(indexPath, INDEX_HEADER + "\n");
  const done: SiteRecord[] = [];
  const queue = sites.filter((s) => !existsSync(join(dir, `${s.domain}.json.gz`)));
  log(`${sites.length} site(s) listed, ${sites.length - queue.length} already done for ${o.date}, ${queue.length} to run.`);
  let n = 0;
  await Promise.all(
    Array.from({ length: o.parallel }, async () => {
      for (let s = queue.shift(); s !== undefined; s = queue.shift()) {
        const rec = buildRecord(s, o.date, await runner(s, o));
        writeFileSync(join(dir, `${s.domain}.json.gz`), gzipSync(JSON.stringify(rec)));
        appendFileSync(indexPath, indexRow(rec) + "\n");
        done.push(rec);
        log(`[${++n}] ${s.domain} (${s.tier}): ${rec.status}${rec.status === "ok" ? ` ${indexRow(rec).split(",")[3]}/100` : rec.error ? ` - ${rec.error.slice(0, 80)}` : ""}`);
      }
    }),
  );
  return done;
}

export function readRecord(path: string): SiteRecord {
  return JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as SiteRecord;
}

export function listRecords(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json.gz")) : [];
}

async function main() {
  const o = parseBatchArgs(process.argv.slice(2));
  if ("error" in o) {
    console.error(o.error);
    process.exit(2);
  }
  const { sites, errors } = parseSiteList(readFileSync(resolve(o.list), "utf8"));
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(2);
  }
  const recs = await runBatch(sites, o);
  const bad = recs.filter((r) => r.status !== "ok" && r.status !== "blocked_by_robots").length;
  console.log(`Done. ${recs.length} site(s) this run; ${bad} could not be audited. Results: ${join(resolve(o.out), o.date)}`);
}

if (process.argv[1] && /batch-audit\.ts$/.test(process.argv[1])) void main();
