/**
 * Headline numbers of one scan, from the release table (summary.csv). Prints Markdown.
 *   npx tsx scripts/analyze.ts --csv dist/scan_date=2026-12-07/summary.csv
 * Every figure says what it is a share of. "Audited" means status ok (the start page was read and scored).
 */
import { readFileSync } from "node:fs";
import { splitCsv, type Row } from "./build-dataset";

const pct = (a: number, b: number) => (b === 0 ? "n/a" : `${((100 * a) / b).toFixed(1)}%`);
const nf = (n: number) => n.toLocaleString("en-US");
const med = (v: number[]) => { if (!v.length) return NaN; const s = [...v].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const quant = (v: number[], q: number) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN; };
const list = (s: string | undefined) => (s ?? "").split(";").map((x) => x.trim()).filter(Boolean);

export function readTable(text: string): Row[] {
  const lines = text.split("\n").filter(Boolean);
  const head = splitCsv(lines[0] ?? "");
  return lines.slice(1).map((l) => { const c = splitCsv(l); const r: Row = {}; head.forEach((h, i) => (r[h] = c[i] ?? "")); return r; });
}

export function analyze(rows: Row[]): string {
  const out: string[] = [];
  const ok = rows.filter((r) => r.status === "ok");
  const status: Record<string, number> = {};
  for (const r of rows) status[r.status] = (status[r.status] ?? 0) + 1;
  out.push(`## Scan ${rows[0]?.scan_date ?? ""}: ${nf(rows.length)} domains`, "", "| Status | Domains | Share of all |", "|---|---:|---:|");
  for (const [k, v] of Object.entries(status).sort((a, b) => b[1] - a[1])) out.push(`| ${k} | ${nf(v)} | ${pct(v, rows.length)} |`);

  const scores = ok.map((r) => Number(r.score));
  out.push("", `### Scores (audited sites only, n = ${nf(ok.length)})`, "",
    `Median ${med(scores)}, 10th percentile ${quant(scores, 0.1)}, 90th percentile ${quant(scores, 0.9)}. Score 80 or more: ${pct(scores.filter((s) => s >= 80).length, ok.length)}; below 40: ${pct(scores.filter((s) => s < 40).length, ok.length)}.`, "");
  out.push("| Pillar | Median | Measured on |", "|---|---:|---:|");
  for (const p of ["crawler_access", "entity_graph", "machine_context", "citability"]) {
    const v = ok.filter((r) => r[p] !== "").map((r) => Number(r[p]));
    out.push(`| ${p} | ${med(v)} | ${pct(v.length, ok.length)} of audited |`);
  }

  const blocked = ok.map((r) => list(r.bots_blocked_by_robots));
  const anyBlocked = blocked.filter((b) => b.length > 0).length;
  const many = blocked.filter((b) => b.length >= 5).length;
  out.push("", `### robots.txt and AI crawlers (audited sites, n = ${nf(ok.length)})`, "",
    `At least one crawler token disallowed in robots.txt: **${pct(anyBlocked, ok.length)}** (${nf(anyBlocked)}). Five or more tokens disallowed: ${pct(many, ok.length)} (${nf(many)}).`, "");
  const tok: Record<string, number> = {};
  for (const b of blocked) for (const t of new Set(b)) tok[t] = (tok[t] ?? 0) + 1;
  out.push("| Token | Sites that disallow it | Share of audited |", "|---|---:|---:|");
  for (const [t, n] of Object.entries(tok).sort((a, b) => b[1] - a[1]).slice(0, 15)) out.push(`| ${t} | ${nf(n)} | ${pct(n, ok.length)} |`);
  out.push("", "Tokens such as Google-Extended and Applebot-Extended are control tokens, not crawlers. Sites that disallow our own crawler (status blocked_by_robots) are not in this table because nothing else was fetched from them.");

  const server = ok.filter((r) => list(r.bots_blocked_by_server).length > 0).length;
  out.push("", `### Refused by the server (audited sites)`, "", `A simulated crawler request was refused while a normal browser request was served: ${pct(server, ok.length)} (${nf(server)}). These requests come from a data-centre address with another crawler's user-agent, so this shows how the server treats such a request, not what the real crawler experiences.`);

  out.push("", "### By rank band (audited sites)", "", "| Rank | Audited | Disallow at least one AI token | Median score |", "|---|---:|---:|---:|");
  for (const [label, lo, hi] of [["1 to 10,000", 1, 10_000], ["10,001 to 100,000", 10_001, 100_000], ["100,001 to 1,000,000", 100_001, 1_000_000]] as const) {
    const band = ok.filter((r) => Number(r.rank) >= lo && Number(r.rank) <= hi);
    const b = band.filter((r) => list(r.bots_blocked_by_robots).length > 0).length;
    out.push(`| ${label} | ${nf(band.length)} | ${pct(b, band.length)} | ${med(band.map((r) => Number(r.score)))} |`);
  }
  out.push("");
  return out.join("\n");
}

if (process.argv[1] && /analyze\.ts$/.test(process.argv[1])) {
  const i = process.argv.indexOf("--csv");
  if (i < 0 || !process.argv[i + 1]) { console.error("Usage: analyze.ts --csv <summary.csv>"); process.exit(2); }
  console.log(analyze(readTable(readFileSync(process.argv[i + 1], "utf8"))));
}
