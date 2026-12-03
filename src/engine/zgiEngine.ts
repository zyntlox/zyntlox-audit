import type { SitemapAnalysis } from "./sitemapAnalysis";
import type { HttpAnalysis } from "./httpAnalysis";
import type { PageWeight } from "./pageWeight";
import type { ContentAccess } from "./contentAccess";
import type { PageStructure } from "./pageStructure";
import type { AccessibilityAnalysis } from "./accessibilityAnalysis";
import type { LlmsAnalysis, MarkdownNegotiation, ApiCatalogCheck } from "./llmsAnalysis";
import type { SchemaAnalysis } from "./schemaAnalysis";
import { buildCrawlReport, type SiteCrawl } from "./siteCrawl";
import { EngineStatus, ForensicData, GeoAuditResult, GeoCheck, CrawlerProbe, Problem } from "./types";
import { evaluateRobotsAccess } from "./robotsParser";
import { CRAWLER_REGISTRY } from "./crawlerRegistry";
import { ZGI_VERSION, scoreAudit, Observations } from "./zgiScoring";
import { CATEGORIES, TEST_CATALOG, testById } from "./zgiTests";
import { buildFindings } from "./zgiFindings";

/**
 * Thrown when robots.txt could not be read at all. Every crawler result depends on that one file,
 * so without it there is no honest crawler-access score to report. Callers should surface the
 * message to the user instead of presenting a number.
 */
export class CrawlerDataUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CrawlerDataUnavailableError";
  }
}

// Effort is a fixed property of the fix, not a judgement about the site. (Stage 5 moves this into
// the findings library.)
const EFFORT: Record<string, Problem["effort"]> = {
  "GEO-120-SIMULATED-ACCESS": "Medium", "GEO-501-TLS": "Medium", "GEO-401-STAT-DENSITY": "Medium",
};

/** Optional measurements from the other analysis modules; each is null/absent when it was not run. */
export interface EngineExtras {
  sitemap?: SitemapAnalysis | null;
  http?: HttpAnalysis | null;
  pageWeight?: PageWeight | null;
  contentAccess?: ContentAccess | null;
  /** The server's own HTML weight, when pageWeight is the rendered page. */
  servedPageWeight?: PageWeight | null;
  structure?: PageStructure | null;
  accessibility?: AccessibilityAnalysis | null;
  llms?: LlmsAnalysis | null;
  mdNeg?: MarkdownNegotiation | null;
  apiCatalog?: ApiCatalogCheck | null;
  schema?: SchemaAnalysis | null;
  crawl?: SiteCrawl | null;
}

/**
 * Every measurement the engine accepts. `satisfies` makes this list fail to compile when a field is
 * added to EngineExtras without being listed, and the CLI's parity test then fails until the CLI
 * supplies it too, so the website and the command line cannot drift apart silently.
 */
export const ENGINE_EXTRAS_KEYS = {
  sitemap: true, http: true, pageWeight: true, contentAccess: true, servedPageWeight: true, structure: true,
  accessibility: true, llms: true, mdNeg: true, apiCatalog: true, schema: true, crawl: true,
} as const satisfies Record<keyof EngineExtras, true>;

export function computeZgiMathematicalAudit(
  siteUrl: string,
  forensicData?: ForensicData | null,
  markdown?: string | null,
  probes?: CrawlerProbe[] | null,
  pageRendered = true,
  extras: EngineExtras = {}
): GeoAuditResult {
  const text = markdown || "";
  const { sitemap = null, http = null, pageWeight = null, contentAccess = null, servedPageWeight = null, structure = null, accessibility = null, llms = null, mdNeg = null, apiCatalog = null, schema = null, crawl = null } = extras;

  // 1. robots.txt, evaluated per RFC 9309 for every registered crawler.
  const crawlerResults = CRAWLER_REGISTRY.map((spec) => {
    const access = evaluateRobotsAccess(forensicData?.robots, spec.token);
    return { ...spec, state: access.state, allowed: access.state === "allowed", matchedRule: access.evidence };
  });

  // All bots read the same robots.txt, so it is all-or-nothing: if the file could not be read,
  // no bot result is trustworthy. Refuse to score rather than report a fake "everything allowed".
  const unknown = crawlerResults.filter((b) => b.state === "inconclusive");
  if (unknown.length === crawlerResults.length) {
    throw new CrawlerDataUnavailableError(
      `We couldn't read this site's robots.txt (${unknown[0].matchedRule}) so a crawler-access score would be unreliable. Please try again in a minute.`
    );
  }

  // 2. Structured data and page-text facts.
  let hasOrg = false;
  let hasFaq = false;
  let hasSameAs = false;
  (forensicData?.schemas || []).forEach((s) => {
    try {
      const str = JSON.stringify(s).toLowerCase();
      if (str.includes("organization") || str.includes("corporation")) hasOrg = true;
      if (str.includes("faqpage")) hasFaq = true;
      if (str.includes("sameas")) hasSameAs = true;
    } catch {}
  });
  const statFigures = (text.match(/\b\d+(?:\.\d+)?%|\$\s?\d+|\b\d{1,3}(?:,\d{3})+\b/g) || []).length;
  const sitemaps = forensicData?.robots?.sitemapsFound ?? [];

  const observations: Observations = {
    pageUrl: siteUrl,
    robots: Object.fromEntries(crawlerResults.map((b) => [b.token, { state: b.state, evidence: b.matchedRule }])),
    sitemapCount: forensicData?.robots ? sitemaps.length : null,
    firstSitemap: sitemaps[0] ?? null,
    probes: probes ?? null,
    tlsProtocol: forensicData?.server?.tlsProtocol ?? null,
    servedOverHttp: siteUrl.toLowerCase().startsWith("http://"),
    hasOrganization: hasOrg,
    hasSameAs,
    hasFaq,
    statFigures,
    llmsStatus: forensicData?.llmsTxt ? forensicData.llmsTxt.status : null,
    robotsStatus: forensicData?.robots ? forensicData.robots.status : null,
    robotsBytes: forensicData?.robots?.rawText != null ? new TextEncoder().encode(forensicData.robots.rawText).length : null,
    robotsText: forensicData?.robots?.rawText ?? null,
    pageRendered,
    sitemap,
    http,
    pageWeight,
    contentAccess,
    structure,
    accessibility,
    llms,
    mdNeg,
    apiCatalog,
    schema,
    crawl,
  };

  const scoring = scoreAudit(observations);
  const geoScore = scoring.score;
  const grade: GeoAuditResult["grade"] =
    geoScore >= 80 ? "Strong" : geoScore >= 60 ? "Good" : geoScore > 0 ? "Needs work" : "Not accessible";

  // Per-engine crawler access: what robots.txt says about each engine's own bots. This is access
  // only; it does not say whether the engine visits, indexes or cites the site.
  const engineOf = (engine: EngineStatus["engine"], tokens: string[], note?: string): EngineStatus => {
    const rows = tokens.map((t) => crawlerResults.find((b) => b.token === t)!);
    const blocked = rows.filter((r) => !r.allowed);
    const status: EngineStatus["status"] =
      blocked.length === 0 ? "Crawl allowed" : blocked.length === rows.length ? "Crawl blocked" : "Partially blocked";
    return {
      engine,
      status,
      summary: rows.map((r) => `${r.name}: ${r.allowed ? "allowed" : "blocked"}`).join(" · ") + (note ? `. ${note}` : ""),
      keyBlocker: blocked.length ? `${blocked.map((r) => r.name).join(", ")} blocked in robots.txt` : null,
    };
  };
  const engines: EngineStatus[] = [
    engineOf("ChatGPT Search", ["OAI-SearchBot", "ChatGPT-User", "GPTBot"]),
    engineOf("Perplexity AI", ["PerplexityBot"]),
    engineOf("Google AI Overviews", ["Googlebot"], "Google-Extended is a separate control token for Gemini training and is not part of this status"),
    engineOf("Claude (Anthropic)", ["Claude-SearchBot", "Claude-User", "ClaudeBot"]),
  ];

  // Displayed checks come straight from the scored tests, so points always add up to the score.
  const checks: GeoCheck[] = scoring.tests
    .filter((t) => t.state !== "not_applicable")
    .map((t) => {
      const def = testById(t.id)!;
      const status: GeoCheck["status"] =
        t.state === "pass" ? "pass" : t.state === "fail" && t.weight > 0 ? "fail" : "warn";
      return {
        id: t.key,
        testId: t.id,
        name: t.name,
        pillar: t.category,
        status,
        state: t.state,
        emerging: def.emerging === true,
        severity: t.severity,
        scoreImpact: Math.round(t.points * 10) / 10,
        maxScore: Math.round(t.maxPoints * 10) / 10,
        finding: t.evidence,
        plainExplanation: def.description,
      };
    });

  // Structured findings for every test that did not pass cleanly (Stage 5).
  const findings = buildFindings(scoring, {
    pageUrl: siteUrl,
    robotsStatus: forensicData?.robots ? forensicData.robots.status : null,
    llmsStatus: forensicData?.llmsTxt ? forensicData.llmsTxt.status : null,
    probes: probes ?? null,
    sitemap,
    http,
    crawl,
  });

  // Priority fixes: the scored findings (fail or partial credit), already ordered by predefined
  // severity then points lost.
  const criticalFlaws: Problem[] = findings
    .filter((f) => (f.testResult === "fail" || f.testResult === "warn") && f.pointsLost > 0)
    .map((f) => ({
      issue: `[${f.id}] ${f.title} (${f.severity}). ${f.observed}`,
      plainIssue: "",
      impact: f.severity === "Critical" || f.severity === "High" ? "High" : f.severity === "Medium" ? "Medium" : "Low",
      effort: EFFORT[f.id] ?? "Easy",
    }));

  const pillarOf = (key: (typeof CATEGORIES)[number]["key"]) => {
    const c = scoring.categories.find((x) => x.key === key)!;
    return { score: Math.round(c.points), max: Math.round(c.maxPoints || c.weight) };
  };

  const cov = scoring.coverage;
  return {
    geoScore,
    grade,
    summary: `ZGI v${ZGI_VERSION}: ${geoScore}/100 (${grade}). Test coverage ${cov.percent}% (${cov.tested} of ${cov.applicable} scored tests produced a result; ${cov.passed} passed, ${cov.warnings} ${cov.warnings === 1 ? "warning" : "warnings"}, ${cov.failed} failed, ${cov.inconclusive + cov.notTested} not verified).`,
    formulaVersion: ZGI_VERSION,
    engines,
    checks,
    criticalFlaws,
    actionableFixes: [],
    pillars: {
      crawlerAccess: pillarOf("crawler_access"),
      llmContext: pillarOf("llm_context"),
      entityGraph: pillarOf("entity_graph"),
      citability: pillarOf("citability"),
    },
    crawlerProbes: probes ?? undefined,
    scoring,
    findings,
    pageWeight,
    servedPageWeight,
    accessibility,
    crawl: crawl ? buildCrawlReport(crawl, sitemap?.locs ?? null) : null,
  };
}

export { TEST_CATALOG };
