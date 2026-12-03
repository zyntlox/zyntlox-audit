import { computeZgiMathematicalAudit } from "../engine/zgiEngine";
import type { EngineExtras } from "../engine/zgiEngine";
import { analyzePageWeight } from "../engine/pageWeight";
import { analyzeContentAccess } from "../engine/contentAccess";
import { analyzePageStructure } from "../engine/pageStructure";
import { analyzeSchemas } from "../engine/schemaAnalysis";
import { analyzeAccessibility, type AxTree } from "../engine/accessibilityAnalysis";
import { analyzeHttp } from "../engine/httpAnalysis";
import { checkMarkdownNegotiation } from "../engine/llmsAnalysis";
import { deflateSync, inflateSync } from "node:zlib";
import { extractJsonLd, htmlToText } from "./collect";
import type { CrawlerProbe, ForensicData, GeoAuditResult } from "../engine/types";

/** One test result on one page. */
export interface PageTestResult { testId: string; state: string; name: string; evidence: string }

export interface PageAudit {
  url: string;
  score: number;
  grade: string;
  passed: number;
  warnings: number;
  failed: number;
  notVerified: number;
  /** Only tests that did not pass (warn, fail), so a 500-page report stays readable. */
  issues: PageTestResult[];
}

export interface SiteSummaryRow { testId: string; name: string; pagesFailed: number; pagesWarned: number; pagesPassed: number; example: string | null }

/** What one page contributes. Kept instead of the HTML so a 500-page crawl does not hold 500 pages in memory. */
export interface PageInputs {
  url: string;
  /** The page text, compressed: a big crawl keeps thousands of these until the site-wide checks finish. */
  textZ: Buffer;
  schemas: unknown[];
  specific: Pick<EngineExtras, "pageWeight" | "contentAccess" | "structure" | "schema" | "http" | "mdNeg" | "accessibility" | "servedPageWeight">;
}

/** `rendered` and `axTree` come from the user's own Chrome (--browser); without them those tests stay "not verified". */
export function analyzePageHtml(url: string, html: string, rendered: { html: string; axTree: AxTree } | null = null): PageInputs {
  const best = rendered?.html ?? html;
  const schemas = extractJsonLd(best);
  return {
    url,
    textZ: deflateSync(Buffer.from(htmlToText(best), "utf8")),
    schemas,
    specific: {
      pageWeight: analyzePageWeight(best, rendered ? "rendered" : "served"),
      servedPageWeight: rendered ? analyzePageWeight(html, "served") : null,
      contentAccess: analyzeContentAccess({ servedHtml: html, renderedHtml: rendered?.html ?? null }),
      structure: analyzePageStructure(best, url),
      accessibility: analyzeAccessibility(rendered?.axTree ?? null, best),
      schema: analyzeSchemas(schemas, url),
      http: null,
      mdNeg: null,
    },
  };
}

/** The checks that describe this one URL's server behaviour: response, redirects, speed, compression, caching, Markdown. */
export async function measureUrl(url: string): Promise<Pick<EngineExtras, "http" | "mdNeg">> {
  const allowUrl = async () => true;
  const [http, mdNeg] = await Promise.all([analyzeHttp(url, { allowUrl }).catch(() => null), checkMarkdownNegotiation(url, { allowUrl }).catch(() => null)]);
  return { http, mdNeg };
}

/**
 * Measurements about the whole site (sitemap, llms.txt, API catalog, the crawl) are made once and shared;
 * everything about a page (its HTML, structure, schema, accessibility, server response, redirects, speed,
 * caching, Markdown, and what robots.txt says about its path) is measured for that page itself.
 */
export function pageExtras(p: PageInputs, site: EngineExtras): EngineExtras {
  // crawl is null on purpose: the crawl-wide tests (GEO-8xx, all weight 0) are site-wide and are reported once on the start page. Passing the whole crawl to every page made the work grow with pages squared (10,000 pages did not finish in 48 minutes).
  return { sitemap: site.sitemap ?? null, crawl: null, llms: site.llms ?? null, apiCatalog: site.apiCatalog ?? null, ...p.specific };
}

export function summarizePage(url: string, audit: GeoAuditResult): PageAudit {
  const tests = audit.scoring!.tests.filter((t) => PAGE_LEVEL_TEST.test(t.id));
  const issues = tests.filter((t) => t.state === "fail" || t.state === "warn").map((t) => ({ testId: t.id, state: t.state, name: t.name, evidence: t.evidence }));
  return {
    url,
    score: audit.geoScore,
    grade: audit.grade,
    passed: tests.filter((t) => t.state === "pass").length,
    warnings: tests.filter((t) => t.state === "warn").length,
    failed: tests.filter((t) => t.state === "fail").length,
    notVerified: tests.filter((t) => t.state === "inconclusive" || t.state === "not_tested").length,
    issues,
  };
}

/** Runs the tests on one fetched page. Returns null if the engine cannot score it. */
export function auditPage(p: PageInputs, site: EngineExtras, forensic: ForensicData, probes: CrawlerProbe[] | null): { page: PageAudit; all: PageTestResult[] } | null {
  try {
    const audit = computeZgiMathematicalAudit(p.url, { ...forensic, schemas: p.schemas }, inflateSync(p.textZ).toString("utf8"), probes, false, pageExtras(p, site));
    // Only the page-level tests, and evidence only where something needs attention: keeps 10,000 pages small in memory.
    const all = audit.scoring!.tests.filter((t) => PAGE_LEVEL_TEST.test(t.id)).map((t) => ({ testId: t.id, state: t.state, name: t.name, evidence: t.state === "fail" || t.state === "warn" ? t.evidence : "" }));
    return { page: summarizePage(p.url, audit), all };
  } catch {
    return null;
  }
}

/**
 * Tests about the whole site (same answer on every page): sitemap and llms.txt, TLS certificate,
 * robots.txt size and availability, the 404 probe, and the crawl-wide link checks. Everything else
 * is measured for each page. Kept out of the per-page counts and the summary so they are not repeated.
 */
export const SITE_WIDE_TEST = /^GEO-(2\d\d|501|502|509|51\d|8\d\d)-/;
export const PAGE_LEVEL_TEST = { test: (id: string) => !SITE_WIDE_TEST.test(id) };

export function summarizeSite(perPage: { url: string; all: PageTestResult[] }[]): SiteSummaryRow[] {
  const rows = new Map<string, SiteSummaryRow>();
  for (const p of perPage) {
    for (const t of p.all) {
      if (!PAGE_LEVEL_TEST.test(t.testId)) continue;
      const r = rows.get(t.testId) ?? { testId: t.testId, name: t.name, pagesFailed: 0, pagesWarned: 0, pagesPassed: 0, example: null };
      if (t.state === "fail") { r.pagesFailed++; r.example ??= p.url; }
      else if (t.state === "warn") { r.pagesWarned++; r.example ??= p.url; }
      else if (t.state === "pass") r.pagesPassed++;
      rows.set(t.testId, r);
    }
  }
  return [...rows.values()].filter((r) => r.pagesFailed + r.pagesWarned > 0).sort((a, b) => b.pagesFailed + b.pagesWarned - (a.pagesFailed + a.pagesWarned) || a.testId.localeCompare(b.testId));
}
