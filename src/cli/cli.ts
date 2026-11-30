import { collect } from "./collect";
import { analyzeSitemaps } from "../engine/sitemapAnalysis";
import { analyzeHttp } from "../engine/httpAnalysis";
import { clampCrawlPages, crawlSite, makeCrawlSeed } from "../engine/siteCrawl";
import { analyzePageWeight } from "../engine/pageWeight";
import { analyzeContentAccess } from "../engine/contentAccess";
import { analyzePageStructure } from "../engine/pageStructure";
import { analyzeSchemas } from "../engine/schemaAnalysis";
import { computeZgiMathematicalAudit, CrawlerDataUnavailableError } from "../engine/zgiEngine";
import { ZGI_VERSION } from "../engine/zgiScoring";
import { probeCrawlers } from "../engine/crawlerProbe";
import type { CrawlerProbe, GeoAuditResult } from "../engine/types";

const HELP = `zyntlox-audit — deterministic GEO audit (ZGI v${ZGI_VERSION})

Usage: zyntlox-audit <url> [options]

Options:
  --json             Print the result as JSON
  --min-score <n>    Exit with code 1 if the ZGI score is below n (for CI)
  --no-probe         Skip the simulated per-crawler requests (robots.txt only)
  --max-pages <n>    Pages to check in the site crawl, the start page included (default 25, at most 50)
  --no-color         Disable colors
  -h, --help         Show this help
  -v, --version      Show version

Exit codes: 0 ok · 1 score below --min-score · 2 could not audit
`;

export interface Args {
  url?: string;
  json: boolean;
  minScore?: number;
  color: boolean;
  probe: boolean;
  /** Pages to check, start page included; undefined = the default. */
  maxPages?: number;
  help: boolean;
  version: boolean;
  error?: string;
}

export function parseArgs(argv: string[], isTty = false, env: Record<string, string | undefined> = {}): Args {
  const a: Args = { json: false, probe: true, color: isTty && !env.NO_COLOR, help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--json") a.json = true;
    else if (t === "--no-color") a.color = false;
    else if (t === "--no-probe") a.probe = false;
    else if (t === "-h" || t === "--help") a.help = true;
    else if (t === "-v" || t === "--version") a.version = true;
    else if (t === "--max-pages") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 50) a.error = "--max-pages needs a whole number from 1 to 50.";
      else a.maxPages = n;
    } else if (t === "--min-score") {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n < 0 || n > 100) a.error = "--min-score needs a number from 0 to 100.";
      else a.minScore = n;
    } else if (t.startsWith("-")) a.error = `Unknown option ${t}.`;
    else if (!a.url) a.url = t;
    else a.error = "Only one URL can be audited at a time.";
  }
  return a;
}

export function render(audit: GeoAuditResult, finalUrl: string, notes: string[], color: boolean, probes: CrawlerProbe[] = []): string {
  const c = (code: number, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const mark = { pass: c(32, "✓"), warn: c(33, "!"), fail: c(31, "✗") };
  const lines: string[] = [];
  lines.push(c(1, `Zyntlox GEO audit`) + c(2, `  ·  ZGI v${ZGI_VERSION}`));
  lines.push(finalUrl, "");
  const scoreColor = audit.geoScore >= 60 ? 32 : audit.geoScore >= 30 ? 33 : 31;
  lines.push(`  ZGI score  ${c(scoreColor, c(1, `${audit.geoScore} / 100`))}  ${audit.grade}`);
  const cov = audit.scoring!.coverage;
  lines.push(`  Coverage   ${cov.percent}%  (${cov.tested} of ${cov.applicable} scored tests · ${cov.passed} passed · ${cov.warnings} warnings · ${cov.failed} failed · ${cov.inconclusive + cov.notTested} not verified)`);
  lines.push("");
  lines.push(c(1, "CATEGORY SCORES"));
  for (const k of audit.scoring!.categories) {
    lines.push(`  ${k.label.padEnd(16)} ${k.score === null ? "not scored" : `${Math.round(k.score)}%`}  ${c(2, `(${k.points.toFixed(1)} of ${k.maxPoints.toFixed(1)} points)`)}`);
  }
  lines.push("");
  const groups: [string, GeoAuditResult["checks"][number]["pillar"]][] = [
    ["Crawler access", "crawler_access"],
    ["Context", "llm_context"],
    ["Entity", "entity_graph"],
    ["Citability", "citability"],
  ];
  for (const [label, pillar] of groups) {
    lines.push(c(1, label.toUpperCase()));
    for (const k of audit.checks.filter((x) => x.pillar === pillar)) {
      lines.push(`  ${mark[k.status]} ${c(2, k.testId ?? k.id)}  ${k.name}  ${c(2, `[${k.severity}${k.maxScore > 0 ? `, ${k.scoreImpact}/${k.maxScore} pts` : ", not scored"}]`)}`);
      if (k.finding) lines.push(`      ${c(2, k.finding)}`);
    }
    lines.push("");
  }
  if (probes.length > 0) {
    lines.push(c(1, "SIMULATED CRAWLER ACCESS") + c(2, "  (a request sent with each crawler's user agent; not proof the real crawler visits)"));
    for (const p of probes) {
      const ok = p.status === "Accessible" ? mark.pass : p.status === "Not tested" || p.status === "Inconclusive" || p.status === "Redirected" ? mark.warn : mark.fail;
      const http = p.httpStatus === null ? "" : `  HTTP ${p.httpStatus}${p.responseMs !== null ? ` · ${p.responseMs} ms` : ""}`;
      lines.push(`  ${ok} ${p.name.padEnd(17)} ${p.status}${c(2, http)}`);
      if (p.status !== "Accessible") lines.push(`      ${c(2, p.evidence)}`);
    }
    lines.push("");
  }
  for (const n of notes) lines.push(c(2, `Note: ${n}`));
  return lines.join("\n");
}

export async function main(argv: string[]): Promise<number> {
  const a = parseArgs(argv, Boolean(process.stdout.isTTY), process.env);
  if (a.help || (!a.url && !a.version && !a.error)) {
    process.stdout.write(HELP);
    return a.help ? 0 : 2;
  }
  if (a.version) {
    process.stdout.write(`zyntlox-audit 0.1.0 (ZGI v${ZGI_VERSION})\n`);
    return 0;
  }
  if (a.error || !a.url) {
    process.stderr.write(`${a.error}\n\n${HELP}`);
    return 2;
  }

  const got = await collect(a.url);
  if (!got.ok) {
    process.stderr.write(`Error: ${got.error}\n`);
    return 2;
  }
  const probes = a.probe ? await probeCrawlers(got.finalUrl, got.forensic.robots) : [];
  const sitemap = a.probe ? await analyzeSitemaps(new URL(got.finalUrl).origin, got.forensic.robots.sitemapsFound, { allowUrl: async () => true }) : null;
  const http = a.probe ? await analyzeHttp(got.finalUrl, { allowUrl: async () => true }) : null;
  const crawl = a.probe ? await crawlSite(makeCrawlSeed(got.html, got.finalUrl), { allowUrl: async () => true, maxFetch: clampCrawlPages(a.maxPages) }) : null;
  let audit: GeoAuditResult;
  try {
    audit = computeZgiMathematicalAudit(got.finalUrl, got.forensic, got.text, probes.length ? probes : null, false, { sitemap, http, crawl, pageWeight: analyzePageWeight(got.html, "served"), contentAccess: analyzeContentAccess({ servedHtml: got.html, renderedHtml: null }), structure: analyzePageStructure(got.html, got.finalUrl), schema: analyzeSchemas(got.forensic.schemas) });
  } catch (err) {
    if (err instanceof CrawlerDataUnavailableError) {
      process.stderr.write(`Error: ${err.message}\n`);
      return 2;
    }
    throw err;
  }

  if (a.json) {
    process.stdout.write(
      JSON.stringify({ tool: "zyntlox-audit", formulaVersion: ZGI_VERSION, url: got.finalUrl, score: audit.geoScore, grade: audit.grade, categories: audit.scoring!.categories, coverage: audit.scoring!.coverage, checks: audit.scoring!.tests.map((k) => ({ testId: k.id, state: k.state, severity: k.severity, weight: k.weight, points: k.points, maxPoints: k.maxPoints, name: k.name, evidence: k.evidence })), engines: audit.engines, crawlerProbes: probes, crawl: audit.crawl ?? null, findings: audit.findings, notes: got.notes }, null, 2) + "\n"
    );
  } else {
    process.stdout.write(render(audit, got.finalUrl, got.notes, a.color, probes) + "\n");
  }
  return a.minScore !== undefined && audit.geoScore < a.minScore ? 1 : 0;
}
