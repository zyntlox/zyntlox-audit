/**
 * Turns the scanner's summary files into one clean release table.
 *
 *   npx tsx scripts/build-dataset.ts --in scans --out dist --date 2026-12-14 --list-id Y82ZG [--domains domains.csv]
 *
 * --in: a folder that contains <date>/<mode>/summary-*.csv files (the Scan workflow's artifacts, unzipped side by side).
 * Per domain the row with the highest `attempt` is kept (a retry replaces the first try). Output:
 *   <out>/scan_date=<date>/summary.csv.gz   the table, sorted by rank, only the columns of OPEN_COLUMNS
 *   <out>/scan_date=<date>/summary.csv      the same, uncompressed (the Parquet step reads this one)
 *   <out>/scan_date=<date>/MANIFEST.json    row counts, status counts, versions, list id, SHA-256 of each file
 *   <out>/DATA_DICTIONARY.md                generated from COLUMNS below, so the two cannot drift apart
 * It refuses to write anything if the table breaks a rule (unknown status, score outside 0-100, duplicate domain,
 * a domain missing from the frozen list, a malformed header).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join, resolve } from "node:path";

export const STATUSES = ["ok", "blocked_by_robots", "robots_unavailable", "unreachable", "error"] as const;

export interface Column { name: string; type: "string" | "int" | "float" | "date"; meaning: string }

/** The columns of the open table, in order. The data dictionary is generated from this list. */
export const COLUMNS: Column[] = [
  { name: "domain", type: "string", meaning: "The registered domain as listed in domains.csv, lower case, without www." },
  { name: "rank", type: "int", meaning: "Position in the Tranco list used for this dataset (the list ID is in MANIFEST.json). Empty when the domain was not taken from a ranked list." },
  { name: "status", type: "string", meaning: "ok: the start page was audited. blocked_by_robots: robots.txt was read and disallows our crawler (ZyntloxAudit), so nothing else was requested. robots_unavailable: robots.txt could not be read (network error, timeout or HTTP 5xx), which RFC 9309 treats as closed. unreachable: the start page was refused or could not be fetched. error: the scanner failed on this domain." },
  { name: "score", type: "int", meaning: "ZGI score, 0 to 100. Empty unless status is ok." },
  { name: "crawler_access", type: "int", meaning: "Score of the Crawler access pillar, 0 to 100. Empty when nothing in the pillar could be tested (empty is not zero)." },
  { name: "entity_graph", type: "int", meaning: "Score of the Entity pillar, 0 to 100. Empty when it could not be measured (for example no Organization data in the HTML the server sends, because the page needs JavaScript). Empty is not zero." },
  { name: "machine_context", type: "int", meaning: "Score of the Machine context pillar, 0 to 100. Empty when nothing in the pillar could be tested." },
  { name: "citability", type: "int", meaning: "Score of the Citability pillar, 0 to 100 (the share of quantitative figures on the start page, in steps of 20). Empty when it could not be measured." },
  { name: "bots_blocked_by_robots", type: "string", meaning: "Crawler tokens that robots.txt disallows for the start page, separated by semicolons. Includes control tokens such as Google-Extended and Applebot-Extended, which are not crawlers." },
  { name: "bots_blocked_by_server", type: "string", meaning: "Crawlers whose simulated request was refused while a normal browser request was served, separated by semicolons. A request from a data-centre address with another crawler's user-agent string is not that crawler, so this shows how a server treats such a request, not what the real crawler experiences." },
  { name: "robots_status", type: "int", meaning: "HTTP status of robots.txt for rows where robots.txt decided the status. 0 means the request failed (network error or timeout)." },
  { name: "seconds", type: "float", meaning: "Wall-clock seconds the scanner spent on this domain." },
  { name: "scan_date", type: "date", meaning: "The day the scan ran, YYYY-MM-DD (UTC)." },
  { name: "mode", type: "string", meaning: "light: the start page audited with the ZGI tests and the simulated crawler requests." },
  { name: "zgi_version", type: "string", meaning: "Version of the ZGI test catalog and scoring that produced the row." },
  { name: "scanner", type: "string", meaning: "Where the scan ran: github (GitHub-hosted runner), aws or local. The same site can answer differently to different IP ranges, so compare rows from the same scanner." },
  { name: "failure", type: "string", meaning: "For rows that are not ok: network (a timeout or connection error, tried twice) or http (the site answered with a refusal). Empty otherwise." },
  { name: "attempt", type: "int", meaning: "1 = first try, 2 = retry of a network failure. The row kept is the highest attempt." },
];

export const OPEN_COLUMNS = COLUMNS.map((c) => c.name);

/** Splits one CSV line (the scanner quotes a field only when it holds a comma, quote or newline). */
export function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out;
}

export const csvField = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export type Row = Record<string, string>;

/** All rows of the summary files of one date and mode, the highest attempt per domain. */
export function readSummaries(inDir: string, date: string, mode = "light"): { rows: Row[]; files: number; rawRows: number } {
  const dir = join(resolve(inDir), date, mode);
  if (!existsSync(dir)) throw new Error(`No folder ${dir}`);
  const best = new Map<string, Row>();
  let files = 0;
  let rawRows = 0;
  for (const f of readdirSync(dir).filter((x) => x.startsWith("summary-") && x.endsWith(".csv")).sort()) {
    files++;
    const lines = readFileSync(join(dir, f), "utf8").split("\n").filter((l) => l.length > 0);
    const head = splitCsv(lines[0] ?? "");
    for (const need of ["domain", "status", "score", "scan_date"]) if (!head.includes(need)) throw new Error(`${f}: the header has no "${need}" column.`);
    for (const line of lines.slice(1)) {
      const cells = splitCsv(line);
      const row: Row = {};
      head.forEach((h, i) => (row[h] = cells[i] ?? ""));
      rawRows++;
      const cur = best.get(row.domain);
      if (!cur || (Number(row.attempt) || 1) >= (Number(cur.attempt) || 1)) best.set(row.domain, row);
    }
  }
  if (files === 0) throw new Error(`No summary-*.csv files in ${dir}`);
  return { rows: [...best.values()], files, rawRows };
}

export function validate(rows: Row[], frozen: string[] | null): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  const list = frozen ? new Set(frozen) : null;
  for (const r of rows) {
    if (seen.has(r.domain)) errors.push(`${r.domain}: listed twice`);
    seen.add(r.domain);
    if (!(STATUSES as readonly string[]).includes(r.status)) errors.push(`${r.domain}: unknown status "${r.status}"`);
    if (r.score !== "" && !(Number.isInteger(Number(r.score)) && Number(r.score) >= 0 && Number(r.score) <= 100)) errors.push(`${r.domain}: score "${r.score}" is not 0-100`);
    if (r.status === "ok" && r.score === "") errors.push(`${r.domain}: status ok without a score`);
    if (r.status !== "ok" && r.score !== "") errors.push(`${r.domain}: a score on a row that is not ok`);
    for (const p of ["crawler_access", "entity_graph", "machine_context", "citability"]) if (r[p] && !(Number(r[p]) >= 0 && Number(r[p]) <= 100)) errors.push(`${r.domain}: ${p} "${r[p]}" is not 0-100`);
    if (r.rank && !/^\d+$/.test(r.rank)) errors.push(`${r.domain}: rank "${r.rank}" is not a whole number`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.scan_date ?? "")) errors.push(`${r.domain}: scan_date "${r.scan_date}"`);
    if (list && !list.has(r.domain)) errors.push(`${r.domain}: not in the frozen domain list`);
  }
  return errors.slice(0, 50);
}

export const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

export interface Built { csv: string; manifest: Record<string, unknown>; missing: string[] }

export function buildTable(rows: Row[], o: { date: string; listId: string; frozen: string[] | null }): Built {
  const sorted = [...rows].sort((a, b) => (Number(a.rank) || Infinity) - (Number(b.rank) || Infinity) || a.domain.localeCompare(b.domain));
  const csv = [OPEN_COLUMNS.join(","), ...sorted.map((r) => OPEN_COLUMNS.map((c) => csvField(r[c] ?? (c === "attempt" ? "1" : ""))).join(","))].join("\n") + "\n";
  const status: Record<string, number> = {};
  for (const r of rows) status[r.status] = (status[r.status] ?? 0) + 1;
  const have = new Set(rows.map((r) => r.domain));
  const missing = o.frozen ? o.frozen.filter((d) => !have.has(d)) : [];
  const versions = (c: string) => [...new Set(rows.map((r) => r[c]))].sort();
  const manifest = {
    scan_date: o.date, tranco_list_id: o.listId, rows: rows.length, status_counts: status,
    domains_in_frozen_list: o.frozen?.length ?? null, domains_missing_from_scan: missing.length,
    zgi_versions: versions("zgi_version"), scanners: versions("scanner"), modes: versions("mode"),
  };
  return { csv, manifest, missing };
}

export function dataDictionary(): string {
  return [
    "# Data dictionary",
    "",
    "One row per domain and scan date. Empty means *not measured*, never zero. Files are UTF-8 CSV (also gzip-compressed, and Parquet where provided).",
    "",
    "| Column | Type | Meaning |",
    "|---|---|---|",
    ...COLUMNS.map((c) => `| \`${c.name}\` | ${c.type} | ${c.meaning.replace(/\|/g, "\\|")} |`),
    "",
  ].join("\n");
}

/** The columns as a Markdown table (the same rows as the data dictionary). */
function columnsTable(): string[] {
  return ["| Column | Type | Meaning |", "|---|---|---|", ...COLUMNS.map((c) => `| \`${c.name}\` | ${c.type} | ${c.meaning.replace(/\|/g, "\\|")} |`)];
}

/** One real row, shown column by column. Empty cells are written as "(empty)" because empty means not measured, never zero. */
function sampleTable(row: Record<string, string>): string[] {
  return ["| Column | Value |", "|---|---|", ...COLUMNS.map((c) => `| \`${c.name}\` | ${(row[c.name] ?? "") === "" ? "(empty)" : String(row[c.name]).replace(/\|/g, "\\|")} |`)];
}

/** The dataset card (README) for Hugging Face and the release. Wording and license are the owner's to approve. */
export function datasetCard(m: { scan_date: string; tranco_list_id: string; rows: number; status_counts: Record<string, number>; zgi_versions: string[]; scanners: string[]; sample?: Record<string, string> }): string {
  const n = (k: string) => (m.status_counts[k] ?? 0).toLocaleString("en-US");
  return [
    "---",
    "license: cc-by-4.0",
    "pretty_name: AI crawler readiness of about 200,000 websites",
    "language:",
    "- en",
    "tags:",
    "- robots-txt",
    "- ai-crawlers",
    "- llms-txt",
    "- web-crawling",
    "size_categories:",
    "- 100K<n<1M",
    "configs:",
    "- config_name: default",
    "  data_files:",
    "  - split: train",
    "    path: \"scan_date=*/summary.parquet\"",
    "---",
    "",
    "# AI crawler readiness of about 200,000 websites",
    "",
    `One row per domain and scan date. Latest snapshot: scan of ${m.scan_date}, ${m.rows.toLocaleString("en-US")} domains. The same domain list is scanned again every month, so rows of different dates can be compared; earlier snapshots stay in their own \`scan_date=\` folders.`,
    "",
    "## What is in it",
    `The domains are every 5th rank of Tranco list ${m.tranco_list_id} (top 1,000,000). The list is fixed once and reused, so changes between months come from the sites, not from a changing list. The table is \`scan_date=<date>/summary.parquet\`; the same rows are also there as CSV and gzipped CSV. Columns are described in DATA_DICTIONARY.md; counts and checksums are in MANIFEST.json. The viewer shows all snapshots together: filter on the \`scan_date\` column to pick one.`,
    "",
    "## Load the data",
    "All snapshots as one table (`pip install datasets pandas`); `scan_date` tells the snapshots apart:",
    "",
    "```python",
    "from datasets import load_dataset",
    "df = load_dataset(\"zyntlox/ai-crawler-readiness\", split=\"train\").to_pandas()",
    "latest = df[df[\"scan_date\"] == df[\"scan_date\"].max()]",
    "```",
    "",
    "One snapshot straight from its Parquet file (`pip install pandas pyarrow huggingface_hub`):",
    "",
    "```python",
    "import pandas as pd",
    `df = pd.read_parquet("hf://datasets/zyntlox/ai-crawler-readiness/scan_date=${m.scan_date}/summary.parquet")`,
    "```",
    "",
    "## How it was measured",
    `Our open scanner (https://github.com/zyntlox/zyntlox-audit) read robots.txt first and obeyed it for the user agent \`ZyntloxAudit\`; it fetched public pages only, 3 pages per domain (10 for the top 10,000 ranks). Scores come from the Zyntlox GEO Index (ZGI ${m.zgi_versions.join(", ")}), a fixed set of documented tests: no language model is involved, so the same page gives the same score. The scan ran on: ${m.scanners.join(", ")}.`,
    "",
    "## More",
    "The report with the method and its limits: https://zyntlox.com/research/ai-crawlers-200k-domains . Scanner and releases: https://github.com/zyntlox/zyntlox-audit .",
    "",
    "## Audit your own site",
    "The same tests are available as a free command-line tool (Node.js 20 or newer, no account): `npx zyntlox-audit https://example.com`. It is on npm as [zyntlox-audit](https://www.npmjs.com/package/zyntlox-audit); the source is at https://github.com/zyntlox/zyntlox-audit.",
    "",
    "## Status of a row",
    `- ok (${n("ok")}): the start page was audited and has a score.`,
    `- blocked_by_robots (${n("blocked_by_robots")}): robots.txt was read and disallows our crawler, so nothing else was requested.`,
    `- robots_unavailable (${n("robots_unavailable")}): robots.txt could not be read (network error, timeout or HTTP 5xx). RFC 9309 treats this as closed.`,
    `- unreachable (${n("unreachable")}): the start page was refused or could not be fetched.`,
    `- error (${n("error")}): the scanner failed on this domain.`,
    "",
    "## Columns",
    "One row per domain and scan date. The same text is in DATA_DICTIONARY.md.",
    "",
    ...columnsTable(),
    "",
    ...(m.sample ? ["## Example row", `A real row of the scan of ${m.scan_date}: the best ranked domain that was audited. A cell that is empty in the file is shown as (empty); the column text above says what empty means for that column.`, "", ...sampleTable(m.sample), ""] : []),
    "## Read this before using it",
    "- It is a sample of the Tranco top 1,000,000, not the whole web.",
    "- A row without a score is not a missing value: the site refused, did not answer, or no longer exists. Empty means not measured, never zero.",
    "- Many unreachable and unreadable rows are domains that are not websites (infrastructure, parked or expired domains). A test on a random sample of unreadable robots.txt rows found mostly host names that do not resolve, time-outs and invalid certificates; it did not prove the cause for every row.",
    "- Requests come from data-centre addresses. A site can answer a data-centre address differently from a normal visitor.",
    "- The scores describe how ready a site is for AI crawlers by the ZGI tests. They are not a ranking of how often a site is cited by AI answers.",
    "",
    "## License and citation",
    "The data is released under CC BY 4.0. Please cite as: Zyntlox, *AI crawler readiness of about 200,000 websites*, monthly snapshots (the `scan_date` column gives the day of each), https://zyntlox.com.",
    "",
  ].join("\n");
}

export function parseArgs(argv: string[]): { in: string; out: string; date: string; listId: string; domains?: string } | { error: string } {
  const o: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith("--")) return { error: `Unexpected ${argv[i]}.` };
    o[argv[i].slice(2)] = argv[i + 1] ?? "";
  }
  if (!o.in || !o.out || !/^\d{4}-\d{2}-\d{2}$/.test(o.date ?? "") || !o["list-id"]) return { error: "Usage: --in <dir> --out <dir> --date YYYY-MM-DD --list-id <Tranco list ID> [--domains domains.csv]" };
  return { in: o.in, out: o.out, date: o.date, listId: o["list-id"], ...(o.domains ? { domains: o.domains } : {}) };
}

export function readFrozen(path: string): string[] {
  // Same normalisation as the scanner's list parser: lower case, no leading "www." (Tranco lists some hosts with it).
  const names = readFileSync(path, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => (l.includes(",") ? l.split(",")[1].trim() : l).toLowerCase().replace(/^www\./, ""));
  return [...new Set(names)];
}

export function main(argv: string[]): number {
  const a = parseArgs(argv);
  if ("error" in a) { console.error(a.error); return 2; }
  const { rows, files, rawRows } = readSummaries(a.in, a.date);
  const frozen = a.domains ? readFrozen(a.domains) : null;
  const errors = validate(rows, frozen);
  if (errors.length) { console.error(`The table breaks ${errors.length}+ rule(s), nothing was written:\n  ` + errors.slice(0, 10).join("\n  ")); return 1; }
  const built = buildTable(rows, { date: a.date, listId: a.listId, frozen });
  const dir = join(resolve(a.out), `scan_date=${a.date}`);
  mkdirSync(dir, { recursive: true });
  const gz = gzipSync(built.csv);
  writeFileSync(join(dir, "summary.csv"), built.csv);
  writeFileSync(join(dir, "summary.csv.gz"), gz);
  writeFileSync(join(dir, "MANIFEST.json"), JSON.stringify({ ...built.manifest, source_files: files, source_rows: rawRows, sha256: { "summary.csv": sha256(built.csv), "summary.csv.gz": sha256(gz) } }, null, 2) + "\n");
  writeFileSync(join(resolve(a.out), "DATA_DICTIONARY.md"), dataDictionary());
  const sample = [...rows].filter((r) => r.status === "ok").sort((x, y) => (Number(x.rank) || Infinity) - (Number(y.rank) || Infinity) || x.domain.localeCompare(y.domain))[0];
  writeFileSync(join(resolve(a.out), "README.md"), datasetCard({ ...(built.manifest as never as Parameters<typeof datasetCard>[0]), ...(sample ? { sample } : {}) }));
  if (built.missing.length) writeFileSync(join(dir, "missing_domains.txt"), built.missing.join("\n") + "\n");
  console.log(`${rows.length} domain(s) from ${files} file(s); ${built.missing.length} of the frozen list missing. ${JSON.stringify(built.manifest.status_counts)}`);
  return 0;
}

if (process.argv[1] && /build-dataset\.ts$/.test(process.argv[1])) process.exit(main(process.argv.slice(2)));
