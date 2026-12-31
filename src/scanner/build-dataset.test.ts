import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { readFrozen, datasetCard, OPEN_COLUMNS, COLUMNS, splitCsv, readSummaries, validate, buildTable, dataDictionary, parseArgs, main } from "./build-dataset";

const HEAD = "domain,rank,status,score,crawler_access,entity_graph,machine_context,citability,bots_blocked_by_robots,bots_blocked_by_server,robots_status,robots_sha256,llms_txt_status,seconds,scan_date,mode,zgi_version,scanner,failure,attempt";
const line = (d: string, rank: number, status: string, score: string, attempt = 1, extra = "") =>
  `${d},${rank},${status},${score},50,,40,20,${extra},,200,abc,404,3.2,2026-12-14,light,3.7,github,${status === "ok" ? "" : "network"},${attempt}`;

function fixture(files: string[][]) {
  const root = mkdtempSync(join(tmpdir(), "bd-"));
  const dir = join(root, "2026-12-14", "light");
  mkdirSync(dir, { recursive: true });
  files.forEach((rows, i) => writeFileSync(join(dir, `summary-${i}.csv`), [HEAD, ...rows].join("\n") + "\n"));
  return root;
}

test("columns match the scanner header and the dictionary lists each one", () => {
  const head = HEAD.split(",");
  for (const c of OPEN_COLUMNS) assert.ok(head.includes(c), c);
  const dict = dataDictionary();
  for (const c of COLUMNS) assert.ok(dict.includes(`\`${c.name}\``));
});

test("splitCsv handles quotes", () => {
  assert.deepEqual(splitCsv('a,"b,c","d""e",'), ["a", "b,c", 'd"e', ""]);
});

test("highest attempt wins per domain, across files", () => {
  const root = fixture([[line("a.com", 1, "unreachable", "", 1), line("b.com", 2, "ok", "80")], [line("a.com", 1, "ok", "70", 2)]]);
  const { rows, files, rawRows } = readSummaries(root, "2026-12-14");
  assert.equal(files, 2);
  assert.equal(rawRows, 3);
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.domain === "a.com")!.status, "ok");
});

test("validate flags bad rows", () => {
  const bad = [
    { domain: "a.com", rank: "1", status: "weird", score: "", scan_date: "2026-12-14" },
    { domain: "b.com", rank: "2", status: "ok", score: "101", scan_date: "2026-12-14" },
    { domain: "c.com", rank: "3", status: "ok", score: "", scan_date: "2026-12-14" },
    { domain: "d.com", rank: "4", status: "unreachable", score: "10", scan_date: "2026-12-14" },
    { domain: "x.com", rank: "5", status: "ok", score: "50", scan_date: "14/12/2026" },
    { domain: "e.com", rank: "6", status: "ok", score: "50", scan_date: "2026-12-14" },
  ];
  const errs = validate(bad, ["a.com", "b.com", "c.com", "d.com", "x.com"]);
  assert.equal(errs.length, 6);
  assert.ok(errs.some((e) => e.includes("not in the frozen")));
  assert.deepEqual(validate([{ domain: "a.com", rank: "1", status: "ok", score: "50", scan_date: "2026-12-14" }], ["a.com"]), []);
});

test("buildTable sorts by rank, reports missing, keeps empty as empty", () => {
  const root = fixture([[line("b.com", 2, "ok", "80"), line("a.com", 1, "ok", "70")]]);
  const { rows } = readSummaries(root, "2026-12-14");
  const b = buildTable(rows, { date: "2026-12-14", listId: "Y82ZG", frozen: ["a.com", "b.com", "c.com"] });
  const lines = b.csv.trim().split("\n");
  assert.equal(lines[0], OPEN_COLUMNS.join(","));
  assert.ok(lines[1].startsWith("a.com,1,"));
  assert.deepEqual(b.missing, ["c.com"]);
  assert.equal(b.manifest.rows, 2);
  assert.ok(!lines[1].includes("robots_sha256"));
});

test("main writes files, refuses on broken rules", () => {
  const root = fixture([[line("a.com", 1, "ok", "70"), line("b.com", 2, "robots_unavailable", "")]]);
  const out = mkdtempSync(join(tmpdir(), "bd-out-"));
  const list = join(out, "domains.csv");
  writeFileSync(list, "1,a.com\n2,b.com\n");
  assert.equal(main(["--in", root, "--out", out, "--date", "2026-12-14", "--list-id", "Y82ZG", "--domains", list]), 0);
  const dir = join(out, "scan_date=2026-12-14");
  assert.equal(gunzipSync(readFileSync(join(dir, "summary.csv.gz"))).toString(), readFileSync(join(dir, "summary.csv"), "utf8"));
  const m = JSON.parse(readFileSync(join(dir, "MANIFEST.json"), "utf8"));
  assert.equal(m.tranco_list_id, "Y82ZG");
  assert.equal(m.sha256["summary.csv"].length, 64);
  assert.ok(existsSync(join(out, "DATA_DICTIONARY.md")));
  const out2 = mkdtempSync(join(tmpdir(), "bd-out-"));
  writeFileSync(list, "1,a.com\n");
  assert.equal(main(["--in", root, "--out", out2, "--date", "2026-12-14", "--list-id", "Y82ZG", "--domains", list]), 1);
  assert.ok(!existsSync(join(out2, "scan_date=2026-12-14")));
});

test("parseArgs", () => {
  assert.ok("error" in parseArgs([]));
  assert.ok(!("error" in parseArgs(["--in", "a", "--out", "b", "--date", "2026-12-14", "--list-id", "X"])));
});

test("the dataset card has the license, the status counts and the limits, and no promises", () => {
  const c = datasetCard({ scan_date: "2026-12-07", tranco_list_id: "Y82ZG", rows: 200000, status_counts: { ok: 115000, blocked_by_robots: 13000 }, zgi_versions: ["3.7"], scanners: ["github"] });
  assert.match(c, /^---\nlicense: cc-by-4.0/);
  assert.match(c, /Y82ZG/);
  assert.match(c, /ok \(115,000\)/);
  assert.match(c, /not the whole web/);
  assert.match(c, /Empty means not measured, never zero/);
  assert.doesNotMatch(c, /\b(beta|team|solo|founder)\b/i);
  assert.match(c, /npx zyntlox-audit https:\/\/example\.com/);
  assert.match(c, /The scan ran on: github\./);
  assert.match(c, /Latest snapshot: scan of 2026-12-07, 200,000 domains/);
  assert.match(c, /filter on the `scan_date` column/);
  assert.match(c, /monthly snapshots/);
  assert.match(c, /## Load the data\n[^\n]*\n\n```python\nfrom datasets import load_dataset\n/);
  assert.match(c, /pd\.read_parquet\("hf:\/\/datasets\/zyntlox\/ai-crawler-readiness\/scan_date=2026-12-07\/summary\.parquet"\)/);
  assert.match(c, /## Columns\n[^\n]*\n\n\| Column \| Type \| Meaning \|/);
  assert.match(c, /\| `bots_blocked_by_robots` \| string \|/);
  assert.match(c, /ai-crawlers-200k-domains/);
  assert.doesNotMatch(c, /## Example row/);
  const withSample = datasetCard({ scan_date: "2026-12-07", tranco_list_id: "Y82ZG", rows: 2, status_counts: { ok: 2 }, zgi_versions: ["3.7"], scanners: ["github"], sample: { domain: "example.com", rank: "7", status: "ok", score: "64", entity_graph: "", scan_date: "2026-12-07" } });
  assert.match(withSample, /## Example row/);
  assert.match(withSample, /\| `domain` \| example\.com \|/);
  assert.match(withSample, /\| `entity_graph` \| \(empty\) \|/);
  assert.doesNotMatch(c, /cite as: .*scan of 2026/);
  // The Hub viewer is pinned to the Parquet table, so the CSV copies of the same rows are not counted again.
  assert.match(c, /configs:\n- config_name: default\n  data_files:\n  - split: train\n    path: "scan_date=\*\/summary\.parquet"\n---/);
});

test("the frozen list is read the way the scanner reads it: no www., no duplicates", () => {
  const f = join(mkdtempSync(join(tmpdir(), "bd-fz-")), "domains.csv");
  writeFileSync(f, "1,google.com\r\n2,www.idf.il\r\n3,IDF.il\r\n4,a.com\r\n");
  assert.deepEqual(readFrozen(f), ["google.com", "idf.il", "a.com"]);
});
