/**
 * Scans many domains in ONE process, built for tens of thousands to millions of domains.
 *
 *   npx tsx scripts/scan.ts --list domains.txt --mode light --out data --scanner github [--date 2026-12-20]
 *        [--pages 1] [--deep-rank 10000 --deep-pages 10] [--concurrency 50] [--shard 0/20] [--limit 1000] [--chunk 500]
 *
 * domains.txt: one domain per line, or `rank,domain` (the Tranco list format). `#` starts a comment.
 *
 * Two modes:
 *  - light: the start page (or --pages N pages of the site, at most 50), robots.txt, sitemap, llms.txt and the
 *    simulated crawler requests (robots.txt obeyed for our crawler). The same audit the command line runs, so scores are comparable with it.
 *  - delta: robots.txt first (nothing else is requested if it disallows our crawler or cannot be read), then the
 *    start page and /llms.txt. No simulated crawler requests. Everything valuable in those answers is kept (see
 *    scanDelta.ts): the robots.txt and llms.txt text, per-crawler verdicts, headers, facts read from the start page.
 *
 * A domain whose request failed on the network (timeout, connection error) gets one more try after the main pass,
 * at a quarter of the concurrency, because an overloaded scanner makes healthy sites look dead. The retry is a new
 * row with attempt 2; per domain the highest attempt is the one that counts. --no-retry skips it.
 *
 * Output (per date and mode):
 *   <out>/<date>/<mode>/chunk-<shard>-<n>.ndjson.gz   one JSON record per domain (the evidence)
 *   <out>/<date>/<mode>/summary-<shard>.csv           one row per domain (the table)
 * A summary row is written only after its chunk has been written, so a stopped run resumes without gaps:
 * running the same command again skips every domain that already has a summary row.
 *
 * Requests per domain come from one host at a time; concurrency is across domains. The engine is the
 * command line's own (runAuditOnce), with the website's short per-request time limits.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join, resolve } from "node:path";
import { parseArgs, runAuditOnce, CLI_VERSION } from "../cli/cli";
import { buildRecord, indexRow, type SiteEntry } from "./batch-audit";
import { ZGI_VERSION } from "../engine/zgiScoring";
import { deltaMeasure } from "./scanDelta";

export type Mode = "light" | "delta";
export type Scanner = "github" | "aws" | "local";

export interface DomainEntry { domain: string; rank: number | null }

/** `domain` or `rank,domain` per line; lower case, scheme and path removed, duplicates dropped, bad lines reported. */
export function parseDomainList(text: string): { domains: DomainEntry[]; errors: string[] } {
  const domains: DomainEntry[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) return;
    const parts = line.split(",").map((x) => x.trim());
    let rank: number | null = null;
    let d = parts[0];
    if (parts.length === 2 && /^\d+$/.test(parts[0])) { rank = Number(parts[0]); d = parts[1]; }
    else if (parts.length !== 1) return void errors.push(`line ${i + 1}: "${raw.trim()}" is not "domain" or "rank,domain"`);
    if (/^domain$/i.test(d)) return;
    const domain = d.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "").replace(/^www\./, "");
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z0-9-]{2,}$/.test(domain)) return void errors.push(`line ${i + 1}: "${d}" is not a domain`);
    if (seen.has(domain)) return;
    seen.add(domain);
    domains.push({ domain, rank });
  });
  return { domains, errors };
}

/** "2/20" -> every 20th domain starting at index 2. */
export function parseShard(s: string): { index: number; count: number } | null {
  const m = /^(\d+)\/(\d+)$/.exec(s);
  if (!m) return null;
  const index = Number(m[1]);
  const count = Number(m[2]);
  return count >= 1 && index < count ? { index, count } : null;
}

export interface ScanOptions {
  list: string; out: string; date: string; mode: Mode; scanner: Scanner;
  concurrency: number; shard: { index: number; count: number }; limit: number; chunk: number;
  /** Pages per domain in light mode, the start page included (1 to 50). Delta mode reads only the start page. */
  pages: number;
  /** Light mode: domains ranked 1..deepRank get deepPages pages instead of `pages` (0 or unset = off). */
  deepRank?: number;
  deepPages?: number;
  /** Second try for network failures after the main pass. */
  retry: boolean;
}

export function parseScanArgs(argv: string[], today = new Date().toISOString().slice(0, 10)): ScanOptions | { error: string } {
  const o: ScanOptions = { list: "", out: "data", date: today, mode: "light", scanner: "local", concurrency: 50, shard: { index: 0, count: 1 }, limit: 0, chunk: 500, pages: 1, retry: true };
  const int = (v: string | undefined, name: string, min: number, max: number): number | string => {
    const n = Number(v);
    return Number.isInteger(n) && n >= min && n <= max ? n : `${name} needs a whole number from ${min} to ${max}.`;
  };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--no-retry") { o.retry = false; continue; }
    const v = argv[++i];
    if (t === "--list") o.list = v ?? "";
    else if (t === "--out") o.out = v ?? "data";
    else if (t === "--date") { if (!/^\d{4}-\d{2}-\d{2}$/.test(v ?? "")) return { error: "--date needs YYYY-MM-DD." }; o.date = v; }
    else if (t === "--mode") { if (v !== "light" && v !== "delta") return { error: "--mode must be light or delta." }; o.mode = v; }
    else if (t === "--scanner") { if (v !== "github" && v !== "aws" && v !== "local") return { error: "--scanner must be github, aws or local." }; o.scanner = v; }
    else if (t === "--shard") { const s = parseShard(v ?? ""); if (!s) return { error: "--shard needs i/n, for example 0/20." }; o.shard = s; }
    else if (t === "--deep-rank" || t === "--deep-pages") {
      const r = int(v, t, t === "--deep-rank" ? 0 : 1, t === "--deep-rank" ? 10_000_000 : 50);
      if (typeof r === "string") return { error: r };
      if (t === "--deep-rank") o.deepRank = r; else o.deepPages = r;
    } else if (t === "--concurrency" || t === "--limit" || t === "--chunk" || t === "--pages") {
      const r = int(v, t, t === "--limit" ? 0 : 1, t === "--concurrency" ? 500 : t === "--pages" ? 50 : 1_000_000);
      if (typeof r === "string") return { error: r };
      if (t === "--concurrency") o.concurrency = r; else if (t === "--limit") o.limit = r; else if (t === "--pages") o.pages = r; else o.chunk = r;
    } else return { error: `Unknown option ${t}.` };
  }
  if (!o.list) return { error: "--list <file> is required." };
  if (o.deepRank && !o.deepPages) return { error: "--deep-rank needs --deep-pages." };
  return o;
}

export interface ScanRecord {
  domain: string; rank: number | null; date: string; mode: Mode; scanner: Scanner; zgiVersion: string; cliVersion: string;
  /** blocked_by_robots: robots.txt was read and disallows our crawler. robots_unavailable: robots.txt could not be read (network error, timeout or HTTP 5xx), which RFC 9309 treats as closed. */
  status: "ok" | "blocked_by_robots" | "robots_unavailable" | "unreachable" | "error";
  durationMs: number; error?: string; result?: Record<string, unknown>;
  /** 1 = main pass, 2 = the retry of a network failure. Per domain the highest attempt counts. */
  attempt: number;
}

/** A site whose robots.txt could not be read is not a site that disallows us; keep the two apart. */
export function reclassify(r: ScanRecord): ScanRecord {
  if (r.status !== "blocked_by_robots") return r;
  const b = (r.result as { blockedByRobots?: { rule?: string | null } } | undefined)?.blockedByRobots;
  return b?.rule && b.rule.startsWith("robots.txt unavailable") ? { ...r, status: "robots_unavailable" } : r;
}

const LIGHT_BUDGET_MS = 90_000;
const DELTA_BUDGET_MS = 30_000;

const withBudget = <T>(p: Promise<T>, ms: number, onTimeout: T): Promise<T> =>
  Promise.race([p, new Promise<T>((r) => setTimeout(() => r(onTimeout), ms).unref())]);

/** Light mode: the command line's own audit of the start page, obeying robots.txt for our crawler. */
export async function scanLight(d: DomainEntry, o: Pick<ScanOptions, "date" | "scanner"> & { pages?: number }): Promise<ScanRecord> {
  const started = Date.now();
  const base = { domain: d.domain, rank: d.rank, date: o.date, mode: "light" as const, scanner: o.scanner, zgiVersion: ZGI_VERSION, cliVersion: CLI_VERSION, attempt: 1 };
  const args = parseArgs([`https://${d.domain}`, "--json", "--respect-robots", "--max-pages", String(o.pages ?? 1)], false, {});
  try {
    const out = await withBudget(runAuditOnce(args), LIGHT_BUDGET_MS, null);
    if (!out) return { ...base, status: "error", durationMs: Date.now() - started, error: `no answer within ${LIGHT_BUDGET_MS / 1000} s` };
    const site: SiteEntry = { domain: d.domain, tier: "small" };
    const rec = buildRecord(site, o.date, { code: out.code, stdout: out.json ? JSON.stringify(out.json) : "", stderr: out.error ?? "", durationMs: Date.now() - started });
    return reclassify({ ...base, status: rec.status, durationMs: rec.durationMs, ...(rec.error ? { error: rec.error } : {}), ...(rec.result ? { result: rec.result } : {}) });
  } catch (e) {
    return { ...base, status: "error", durationMs: Date.now() - started, error: String(e instanceof Error ? e.message : e).slice(0, 300) };
  }
}

/** Delta mode: see scanDelta.ts. */
export async function scanDelta(d: DomainEntry, o: Pick<ScanOptions, "date" | "scanner">, deps: { fetchImpl?: typeof fetch } = {}): Promise<ScanRecord> {
  const started = Date.now();
  const base = { domain: d.domain, rank: d.rank, date: o.date, mode: "delta" as const, scanner: o.scanner, zgiVersion: ZGI_VERSION, cliVersion: CLI_VERSION, attempt: 1 };
  try {
    const out = await withBudget(deltaMeasure(d.domain, deps.fetchImpl), DELTA_BUDGET_MS, null);
    if (!out) return { ...base, status: "error", durationMs: Date.now() - started, error: `no answer within ${DELTA_BUDGET_MS / 1000} s` };
    return { ...base, status: out.status, durationMs: Date.now() - started, ...(out.error ? { error: out.error } : {}), result: out.result };
  } catch (e) {
    return { ...base, status: "error", durationMs: Date.now() - started, error: String(e instanceof Error ? e.message : e).slice(0, 300) };
  }
}

/** Why a row failed, for the summary: "network" (worth another try), "http" (the site answered with a refusal), "" (no failure). */
export function failureClass(r: ScanRecord): "network" | "http" | "" {
  if (r.status === "error") return "network";
  if (r.status === "unreachable") return /network error or timeout/i.test(r.error ?? "") ? "network" : "http";
  if (r.status === "robots_unavailable") {
    const st = (r.result as { blockedByRobots?: { robotsStatus?: number }; robotsStatus?: number } | undefined);
    const code = st?.blockedByRobots?.robotsStatus ?? st?.robotsStatus ?? 0;
    return code === 0 ? "network" : "http";
  }
  return "";
}

export const SUMMARY_HEADER =
  "domain,rank,status,score,crawler_access,entity_graph,machine_context,citability,bots_blocked_by_robots,bots_blocked_by_server,robots_status,robots_sha256,llms_txt_status,seconds,scan_date,mode,zgi_version,scanner,failure,attempt";

const csv = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function summaryRow(r: ScanRecord): string {
  const res = (r.result ?? {}) as Record<string, unknown>;
  let cols: unknown[];
  if (r.mode === "light") {
    // The batch runner's own index row decides which pillar is which, so the two tables agree.
    const i = indexRow({ domain: r.domain, tier: "small", date: r.date, status: r.status, exitCode: null, durationMs: r.durationMs, ...(r.result ? { result: r.result } : {}) }).split(",");
    const blocked = (res as { blockedByRobots?: { robotsStatus?: number } }).blockedByRobots;
    cols = [r.domain, r.rank, r.status, i[3], i[4], i[5], i[6], i[7], i[10], i[11], blocked?.robotsStatus ?? "", "", "", (r.durationMs / 1000).toFixed(1)];
  } else {
    cols = [r.domain, r.rank, r.status, "", "", "", "", "", ((res.botsBlockedByRobots as string[] | undefined) ?? []).join(";"), "", res.robotsStatus, res.robotsSha256, res.llmsTxtStatus, (r.durationMs / 1000).toFixed(1)];
  }
  return [...cols, r.date, r.mode, r.zgiVersion, r.scanner, failureClass(r), r.attempt].map(csv).join(",");
}

/** Per domain, the highest attempt in the summary files of this date and mode, and whether it failed on the network. */
export function latestRows(dir: string): Map<string, { attempt: number; failure: string }> {
  const latest = new Map<string, { attempt: number; failure: string }>();
  if (!existsSync(dir)) return latest;
  for (const f of readdirSync(dir).filter((x) => x.startsWith("summary-") && x.endsWith(".csv"))) {
    const lines = readFileSync(join(dir, f), "utf8").split("\n");
    const head = (lines[0] ?? "").split(",");
    const iFail = head.indexOf("failure");
    const iAtt = head.indexOf("attempt");
    for (const line of lines.slice(1)) {
      if (!line) continue;
      const c = line.split(",");
      const attempt = Number(c[iAtt]) || 1;
      const cur = latest.get(c[0]);
      if (!cur || attempt >= cur.attempt) latest.set(c[0], { attempt, failure: c[iFail] ?? "" });
    }
  }
  return latest;
}

/** Domains that already have a summary row for this date and mode, in any shard file. */
export function doneDomains(dir: string): Set<string> {
  return new Set(latestRows(dir).keys());
}

export type Scan = (d: DomainEntry, o: Pick<ScanOptions, "date" | "scanner" | "pages">) => Promise<ScanRecord>;

export async function runScan(all: DomainEntry[], o: ScanOptions, scan: Scan = o.mode === "light" ? scanLight : scanDelta, log: (s: string) => void = console.log): Promise<ScanRecord[]> {
  const dir = join(resolve(o.out), o.date, o.mode);
  mkdirSync(dir, { recursive: true });
  const tag = `${o.shard.index}-of-${o.shard.count}`;
  const summaryPath = join(dir, `summary-${tag}.csv`);
  if (!existsSync(summaryPath)) writeFileSync(summaryPath, SUMMARY_HEADER + "\n");
  const mine = all.filter((_, i) => i % o.shard.count === o.shard.index);
  const limited = o.limit > 0 ? mine.slice(0, o.limit) : mine;
  const seen = latestRows(dir);
  const queue = limited.filter((d) => !seen.has(d.domain));
  log(`${limited.length} domain(s) in shard ${tag}, ${limited.length - queue.length} already done, ${queue.length} to scan (${o.mode}, ${o.concurrency} at a time).`);

  const results: ScanRecord[] = [];
  let buffer: ScanRecord[] = [];
  let chunkNo = readdirSync(dir).filter((f) => f.startsWith(`chunk-${tag}-`)).length;
  const flush = () => {
    if (buffer.length === 0) return;
    const name = `chunk-${tag}-${String(chunkNo++).padStart(5, "0")}.ndjson.gz`;
    writeFileSync(join(dir, name), gzipSync(buffer.map((r) => JSON.stringify(r)).join("\n") + "\n"));
    appendFileSync(summaryPath, buffer.map(summaryRow).join("\n") + "\n");
    buffer = [];
  };
  const pass = async (items: DomainEntry[], concurrency: number, attempt: number, label: string) => {
    const started = Date.now();
    const q = [...items];
    let n = 0;
    await Promise.all(
      Array.from({ length: Math.min(concurrency, q.length) }, async () => {
        for (let d = q.shift(); d !== undefined; d = q.shift()) {
          const deep = (o.deepRank ?? 0) > 0 && d.rank !== null && d.rank <= (o.deepRank ?? 0);
          const rec = { ...(await scan(d, { ...o, pages: deep ? o.deepPages ?? o.pages : o.pages })), attempt };
          results.push(rec);
          buffer.push(rec);
          if (buffer.length >= o.chunk) flush();
          if (++n % 200 === 0) log(`${label}: ${n} done, ${(n / ((Date.now() - started) / 1000)).toFixed(1)} domains/s`);
        }
      }),
    );
    flush();
    const secs = (Date.now() - started) / 1000;
    const of = (st: string) => results.filter((r) => r.attempt === attempt && r.status === st).length;
    log(`${label} finished ${n} domain(s) in ${secs.toFixed(0)} s (${(n / Math.max(secs, 0.001)).toFixed(1)} domains/s). ok ${of("ok")}, blocked_by_robots ${of("blocked_by_robots")}, robots_unavailable ${of("robots_unavailable")}, unreachable ${of("unreachable")}, error ${of("error")}.`);
  };

  await pass(queue, o.concurrency, 1, "pass 1");
  if (o.retry) {
    const now = latestRows(dir);
    const again = limited.filter((d) => { const r = now.get(d.domain); return r !== undefined && r.attempt === 1 && r.failure === "network"; });
    if (again.length > 0) {
      log(`retrying ${again.length} domain(s) that failed on the network, ${Math.max(1, Math.floor(o.concurrency / 4))} at a time.`);
      await pass(again, Math.max(1, Math.floor(o.concurrency / 4)), 2, "retry");
    }
  }
  return results;
}

/** An assertion thrown from undici's HTTP parser when a server answers with a broken message. It is raised from a socket event, so no try/catch sees it, and it used to end the whole process. */
export function isUndiciAssertion(e: unknown): boolean {
  const x = e as { code?: string; stack?: string } | null;
  return !!x && x.code === "ERR_ASSERTION" && /undici/i.test(String(x.stack ?? ""));
}

/** Keeps the scan alive on that assertion (the domain that caused it ends at its own time budget). Any other uncaught error still stops the process. */
export function installCrashGuard(log: (s: string) => void = console.error): void {
  let n = 0;
  process.on("uncaughtException", (e: unknown) => {
    if (isUndiciAssertion(e)) {
      n++;
      if (n <= 20 || n % 100 === 0) log(`ignored an HTTP parser assertion caused by a misbehaving server (${n} so far)`);
      return;
    }
    console.error(e);
    process.exit(1);
  });
}

async function cli(): Promise<number> {
  installCrashGuard();
  const o = parseScanArgs(process.argv.slice(2));
  if ("error" in o) { console.error(o.error); return 2; }
  const { domains, errors } = parseDomainList(readFileSync(o.list, "utf8"));
  if (errors.length) console.warn(`${errors.length} line(s) skipped, first: ${errors[0]}`);
  if (domains.length === 0) { console.error("No domains in the list."); return 2; }
  await runScan(domains, o);
  return 0;
}

if (process.argv[1] && /scan\.ts$/.test(process.argv[1])) {
  cli().then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
}
