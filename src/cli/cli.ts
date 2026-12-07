import { collect } from "./collect";
import { computeZgiMathematicalAudit, CrawlerDataUnavailableError } from "../engine/zgiEngine";
import { buildExtras, CLI_MAX_PAGES, CLI_DEFAULT_PAGES } from "./extras";
import { analyzePageHtml, auditPage, measureUrl, summarizeSite, type PageInputs, type PageAudit, type PageTestResult, type SiteSummaryRow } from "./sitewide";
import { renderWithLocalBrowser } from "./browser";
import { mapLimit } from "../engine/sitemapAnalysis";
import { extractJsonLd, htmlToText, robotsVerdict } from "./collect";
import { ZGI_VERSION } from "../engine/zgiScoring";
import { probeCrawlers } from "../engine/crawlerProbe";
import type { CrawlerProbe, GeoAuditResult } from "../engine/types";

export const CLI_VERSION = "0.4.0";

const HELP = `zyntlox-audit — deterministic GEO audit (ZGI v${ZGI_VERSION})

Usage: zyntlox-audit <url> [options]

Options:
  --json             Print the result as JSON
  --min-score <n>    Exit with code 1 if the ZGI score is below n (for CI)
  --no-probe         Skip the simulated per-crawler requests (robots.txt only)
  --probe-all        Also send the simulated per-crawler requests (about 30 per URL) for EVERY crawled page,
                     not just the start page. Many requests: use with a small --max-pages or on your own site.
  --respect-robots   Obey robots.txt for our crawler (ZyntloxAudit): a page it disallows is not requested and not crawled.
                     Use this when auditing sites that are not yours. The count of skipped pages is reported.
  --no-simulate      Do not send the simulated per-crawler requests (the ones that carry other crawlers' user agents).
                     The crawl and the other checks still run.
  --browser          Also run the page in your own Chrome (needs playwright-core): rendered text and the
                     browser's accessibility tree. Without it those tests are reported as not verified.
  --max-pages <n>    Pages to crawl and test, the start page included (default ${CLI_DEFAULT_PAGES}, at most ${CLI_MAX_PAGES}).
                     Every page gets the page-level checks; --max-pages 1 tests only the start page. With --browser every page is also opened in your Chrome.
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
  browser: boolean;
  probeAll: boolean;
  /** Obey robots.txt for our crawler: do not request or crawl what it disallows. */
  respectRobots: boolean;
  /** false for --no-simulate: no requests that carry other crawlers' user agents (the crawl and other checks still run). */
  simulate: boolean;
  /** Pages to check, start page included; undefined = the default. */
  maxPages?: number;
  help: boolean;
  version: boolean;
  error?: string;
}

export function parseArgs(argv: string[], isTty = false, env: Record<string, string | undefined> = {}): Args {
  const a: Args = { json: false, probe: true, browser: false, probeAll: false, respectRobots: false, simulate: true, color: isTty && !env.NO_COLOR, help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--json") a.json = true;
    else if (t === "--no-color") a.color = false;
    else if (t === "--no-probe") a.probe = false;
    else if (t === "--browser") a.browser = true;
    else if (t === "--probe-all") a.probeAll = true;
    else if (t === "--respect-robots") a.respectRobots = true;
    else if (t === "--no-simulate") a.simulate = false;
    else if (t === "-h" || t === "--help") a.help = true;
    else if (t === "-v" || t === "--version") a.version = true;
    else if (t === "--max-pages") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > CLI_MAX_PAGES) a.error = `--max-pages needs a whole number from 1 to ${CLI_MAX_PAGES}.`;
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

export function renderPages(pages: PageAudit[], summary: SiteSummaryRow[], pagesTested: number, color: boolean): string {
  if (pagesTested <= 1) return "";
  const c = (code: number, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const lines: string[] = [c(1, `ALL PAGES`) + c(2, `  (${pagesTested} pages; every page measured for itself; site-wide tests (sitemap, llms.txt, TLS) are in the audit above)`)];
  lines.push(c(1, "MOST COMMON PAGE ISSUES"));
  for (const r of summary.slice(0, 25)) lines.push(`  ${c(2, r.testId)}  ${r.name}  ${c(2, `[${r.pagesFailed} failed · ${r.pagesWarned} warnings · ${r.pagesPassed} passed]`)}${r.example ? c(2, `  e.g. ${r.example}`) : ""}`);
  if (summary.length === 0) lines.push("  No page-level failures or warnings.");
  lines.push("", c(1, "PAGES, LOWEST SCORE FIRST"));
  for (const p of [...pages].sort((x, y) => x.score - y.score || x.url.localeCompare(y.url)).slice(0, 50)) lines.push(`  ${String(p.score).padStart(3)}  ${p.url}  ${c(2, `${p.failed} failed · ${p.warnings} warnings`)}`);
  if (pages.length > 50) lines.push(c(2, `  … ${pages.length - 50} more pages; use --json for all of them.`));
  return lines.join("\n");
}

export async function main(argv: string[]): Promise<number> {
  const a = parseArgs(argv, Boolean(process.stdout.isTTY), process.env);
  if (a.help || (!a.url && !a.version && !a.error)) {
    process.stdout.write(HELP);
    return a.help ? 0 : 2;
  }
  if (a.version) {
    process.stdout.write(`zyntlox-audit ${CLI_VERSION} (ZGI v${ZGI_VERSION})\n`);
    return 0;
  }
  if (a.error || !a.url) {
    process.stderr.write(`${a.error}\n\n${HELP}`);
    return 2;
  }

  const o = await runAuditOnce(a);
  if (o.json) process.stdout.write(JSON.stringify(o.json, null, 2) + "\n");
  else if (o.text !== undefined) process.stdout.write(o.text);
  else if (o.error) process.stderr.write(`Error: ${o.error}\n`);
  return o.code;
}

/** What one audit produced, without printing it: the command line prints it, the scanner stores it. */
export interface AuditOutcome {
  code: number;
  /** The --json payload (only when args.json is set). */
  json?: Record<string, unknown>;
  /** The human-readable report (only when args.json is not set). */
  text?: string;
  error?: string;
}

/**
 * Runs one audit and returns it. It writes nothing to stdout or stderr, so many can run at once in one process.
 * `a.url` must be set and `a.error` empty; main() checks that first.
 */
export async function runAuditOnce(a: Args): Promise<AuditOutcome> {
  if (!a.url) return { code: 2, error: "No URL." };
  const got = await collect(a.url, { respectRobots: a.respectRobots });
  if (!got.ok) {
    if (got.blockedByRobots && a.json) return { code: 2, error: got.error, json: { tool: "zyntlox-audit", formulaVersion: ZGI_VERSION, url: a.url, blockedByRobots: got.blockedByRobots, error: got.error } };
    return { code: 2, error: got.error };
  }
  const probes = a.probe && a.simulate ? await probeCrawlers(got.finalUrl, got.forensic.robots) : [];
  const notes = [...got.notes];
  let rendered: Awaited<ReturnType<typeof renderWithLocalBrowser>> | null = null;
  let forensic = got.forensic;
  let text = got.text;
  if (a.browser) {
    rendered = await renderWithLocalBrowser(got.finalUrl);
    if (rendered.ok) {
      forensic = { ...forensic, schemas: extractJsonLd(rendered.html) };
      text = htmlToText(rendered.html);
      notes.splice(0, 1, `The page was rendered in your local browser (${rendered.browserVersion}); the accessibility tree comes from that browser, so it can differ slightly from a tree measured elsewhere.`);
    } else {
      notes.unshift(`--browser was not used: ${rendered.reason} Tests that need a browser are reported as not verified.`);
    }
  }
  // Each page is reduced to its measurements as soon as it arrives; the HTML is not kept, so memory stays
  // proportional to the number of pages, not their size.
  const crawledPages: { url: string; inputs: PageInputs | null; html: string | null }[] = [];
  const extras = await buildExtras({
    finalUrl: got.finalUrl, html: got.html, renderedHtml: rendered?.ok ? rendered.html : null, axTree: rendered?.ok ? rendered.axTree : null, forensic, network: a.probe,
    maxPages: a.maxPages ?? CLI_DEFAULT_PAGES,
    skipUrl: a.respectRobots ? (u: string) => { try { const x = new URL(u); return !robotsVerdict(forensic.robots.status, forensic.robots.rawText, x.pathname + x.search).allowed; } catch { return false; } } : undefined,
    // --browser needs the served HTML again later (to compare it with the rendered page); that mode opens one page at a time, so keeping it is acceptable.
    onPage: ({ url, html }) => { crawledPages.push(a.browser ? { url, inputs: null, html } : { url, inputs: analyzePageHtml(url, html), html: null }); },
  });
  let audit: GeoAuditResult;
  try {
    audit = computeZgiMathematicalAudit(got.finalUrl, forensic, text, probes.length ? probes : null, Boolean(rendered?.ok), extras);
  } catch (err) {
    if (err instanceof CrawlerDataUnavailableError) {
      return { code: 2, error: err.message };
    }
    throw err;
  }

  // The same page-level tests on every other page the crawl fetched (the start page is the audit above).
  const perPage: { page: PageAudit; all: PageTestResult[] }[] = [];
  // Each page is measured for itself (HTML, structure, schema, server response, redirects, speed, caching,
  // Markdown; and the browser's accessibility tree with --browser). Gently: a few at a time.
  const measured = await mapLimit(crawledPages, a.browser ? 1 : 4, async (cp) => {
    const r = a.browser ? await renderWithLocalBrowser(cp.url) : null;
    const inputs = cp.inputs ?? analyzePageHtml(cp.url, cp.html ?? "", r?.ok ? { html: r.html, axTree: r.axTree } : null);
    if (a.probe) Object.assign(inputs.specific, await measureUrl(cp.url));
    const pageProbes = a.probe && a.simulate && a.probeAll ? await probeCrawlers(cp.url, forensic.robots) : null;
    return auditPage(inputs, extras, forensic, pageProbes);
  });
  for (const r of measured) if (r) perPage.push(r);
  const siteSummary = summarizeSite([{ url: got.finalUrl, all: audit.scoring!.tests.map((t) => ({ testId: t.id, state: t.state, name: t.name, evidence: t.evidence })) }, ...perPage.map((x) => ({ url: x.page.url, all: x.all }))]);
  const pagesTested = perPage.length + 1;
  if (extras.crawl?.truncated) notes.push(`The crawl stopped at ${extras.crawl.fetched + 1} pages (the limit or the time budget); ${extras.crawl.discovered - extras.crawl.fetched - 1} more URLs were seen but not tested. Raise --max-pages to test more.`);

  const code = a.minScore !== undefined && audit.geoScore < a.minScore ? 1 : 0;
  if (a.json) {
    return { code, json: { pagesTested, skippedByRobots: extras.crawl?.skippedByRobots ?? null, respectRobots: a.respectRobots, pages: [{ url: got.finalUrl, score: audit.geoScore, grade: audit.grade, start: true }, ...perPage.map((x) => x.page)], siteSummary, tool: "zyntlox-audit", formulaVersion: ZGI_VERSION, url: got.finalUrl, score: audit.geoScore, grade: audit.grade, categories: audit.scoring!.categories, coverage: audit.scoring!.coverage, checks: audit.scoring!.tests.map((k) => ({ testId: k.id, state: k.state, severity: k.severity, weight: k.weight, points: k.points, maxPoints: k.maxPoints, name: k.name, evidence: k.evidence })), engines: audit.engines, crawlerProbes: probes, crawl: audit.crawl ?? null, findings: audit.findings, notes } };
  }
  return { code, text: render(audit, got.finalUrl, notes, a.color, probes) + "\n" + renderPages(perPage.map((x) => x.page), siteSummary, pagesTested, a.color) + "\n" };
}

