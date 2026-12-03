export interface Problem {
  issue: string;
  plainIssue: string;
  impact: "High" | "Medium" | "Low";
  effort: "Easy" | "Medium" | "Hard";
}

export interface CodeSnippet {
  language: string;
  code: string;
}

export interface ActionItem {
  text: string;
  plainText: string;
  snippet: CodeSnippet | null;
}

export interface DomImage {
  src: string;
  alt: string | null;
  hasAltAttribute: boolean;
  naturalWidth: number;
  naturalHeight: number;
}

export interface SeoFacts {
  hasHttps: boolean;
  title: string | null;
  titleLength: number;
  titleIsGeneric: boolean;
  metaDescription: string | null;
  metaDescriptionLength: number;
  metaDescriptionIsGeneric: boolean;
  viewportPresent: boolean;
  canonicalPresent: boolean;
  isVerified: boolean;
  robotsDirectives: string | null;
  isNoindex: boolean;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImage: string | null;
  viewportContent: string | null;
  viewportBlocksZoom: boolean;
  langAttribute: string | null;
  faviconPresent: boolean;
  h1Count: number | null;
  domImages: DomImage[] | null;
}

// --- FORENSIC DATA TYPES ---
export interface ForensicData {
  server: {
    status: number;
    tlsProtocol: string | null;
    headers: Record<string, string | null>;
  };
  robots: {
    status: number;
    rawText: string | null;
    sitemapsFound: string[];
  };
  llmsTxt: {
    status: number;
    rawText: string | null;
  };
  schemas: any[];
}

export interface EngineStatus {
  engine: "ChatGPT Search" | "Perplexity AI" | "Google AI Overviews" | "Claude (Anthropic)";
  /** What robots.txt allows for this engine's own crawlers. Says nothing about whether it cites the site. */
  status: "Crawl allowed" | "Partially blocked" | "Crawl blocked";
  summary: string;
  keyBlocker: string | null;
}

export interface GeoCheck {
  id: string;
  /** Stable public identifier, e.g. GEO-102-OAI-SEARCHBOT. Documented in docs/zgi-methodology.md. */
  testId?: string;
  name: string;
  pillar: "crawler_access" | "llm_context" | "entity_graph" | "citability";
  status: "pass" | "warn" | "fail";
  /** Points of the 100-point ZGI this check contributed. */
  scoreImpact: number;
  maxScore: number;
  severity?: ScoredTest["severity"];
  state?: TestState;
  /** Emerging convention: reported separately, never scored. */
  emerging?: boolean;
  finding: string;
  plainExplanation: string;
}

export interface GeoAuditResult {
  geoScore: number;
  /** Version of the ZGI formula that produced geoScore. */
  formulaVersion?: string;
  /** Simulated per-crawler access tests. Absent when they were not run. */
  crawlerProbes?: CrawlerProbe[];
  /** Per-test, per-category scoring with coverage (ZGI v2). */
  scoring?: GeoScoring;
  /** Structured findings for every test that did not pass cleanly. */
  findings?: Finding[];
  /** Page size and token estimate (informational, never scored). */
  pageWeight?: import("./pageWeight").PageWeight | null;
  /** How browser agents see the page: accessibility-tree counts and ARIA markup facts (informational, never scored). */
  accessibility?: import("./accessibilityAnalysis").AccessibilityAnalysis | null;
  /** Multi-page crawl results (page types, per-URL findings). Absent when the crawl was not run. */
  crawl?: import("./siteCrawl").CrawlReport | null;
  /** Weight of the HTML as the server sent it, when pageWeight is the rendered page. */
  servedPageWeight?: import("./pageWeight").PageWeight | null;
  grade: "Strong" | "Good" | "Needs work" | "Not accessible";
  summary: string;
  engines: EngineStatus[];
  checks: GeoCheck[];
  criticalFlaws: Problem[];
  actionableFixes: ActionItem[];
  pillars: {
    crawlerAccess: { score: number; max: number };
    llmContext: { score: number; max: number };
    entityGraph: { score: number; max: number };
    citability: { score: number; max: number };
  };
}

export type CrawlerProbeStatus =
  | "Accessible"
  | "Blocked by robots.txt"
  | "Blocked by server/CDN"
  | "HTTP error"
  | "Redirected"
  | "Inconclusive"
  | "Not tested";

/**
 * Result of requesting a page with a crawler's user-agent string. This is a SIMULATED access test:
 * it does not prove the real crawler has visited, or would be treated the same (providers publish
 * IP ranges that firewalls may check). robots.txt permission is reported separately.
 */
export interface CrawlerProbe {
  crawlerId: string;
  provider: string;
  name: string;
  token: string;
  requestedUrl: string;
  userAgent: string | null;
  userAgentSource: "official_docs" | "pattern" | null;
  robots: { state: "allowed" | "blocked" | "inconclusive"; evidence: string };
  httpStatus: number | null;
  responseMs: number | null;
  redirects: { url: string; status: number }[];
  finalUrl: string | null;
  /** Status the same URL returned to a normal browser user agent, for comparison. */
  controlStatus: number | null;
  /** Response headers that identify a CDN or firewall, if any were present. */
  cdnHints: string[];
  status: CrawlerProbeStatus;
  evidence: string;
  testedAt: string;
}

// ---- Stage 4: ZGI scoring (per-test, per-category, with coverage) ----

export type TestState = "pass" | "warn" | "fail" | "inconclusive" | "not_applicable" | "not_tested";

export interface ScoredTest {
  id: string;
  key: string;
  category: "crawler_access" | "entity_graph" | "llm_context" | "citability";
  name: string;
  severity: "Critical" | "High" | "Medium" | "Low" | "Informational";
  weight: number;
  state: TestState;
  /** 0–1 share of the test's weight that was earned; null when the test is not scored. */
  credit: number | null;
  /** Points of the 100-point ZGI this test contributed / could contribute. */
  points: number;
  maxPoints: number;
  evidence: string;
}

export interface CategoryScore {
  key: ScoredTest["category"];
  label: string;
  weight: number;
  /** 0–100 within the category; null when no test in it could be scored. */
  score: number | null;
  points: number;
  maxPoints: number;
}

export interface ScoreCoverage {
  /** Scored tests (weight > 0) that apply to this site. */
  applicable: number;
  tested: number;
  passed: number;
  warnings: number;
  failed: number;
  inconclusive: number;
  notTested: number;
  notApplicable: number;
  /** tested ÷ applicable, 0–100. */
  percent: number;
}

export interface GeoScoring {
  formulaVersion: string;
  score: number;
  categories: CategoryScore[];
  tests: ScoredTest[];
  coverage: ScoreCoverage;
  /** True only when every applicable scored test produced a result. */
  complete: boolean;
}

// ---- Stage 5: findings ----

export interface FindingEvidence {
  /** What was done, e.g. "robots.txt evaluation for GPTBot" or "GPTBot access simulation". */
  test: string;
  requestedUrl: string;
  /** e.g. "HTTP 200", or null when no HTTP request applies. */
  httpResponse: string | null;
  /** The matched directive, with its line number, when one applies. */
  matchedRule: string | null;
  result: string;
  timestamp: string;
}

/**
 * One reported issue. Every field is either an observed fact or written product documentation
 * (see zgiExplanations.ts); nothing is generated by a model.
 */
export interface Finding {
  /** Same as the test id, e.g. GEO-301-ORG-SCHEMA. */
  id: string;
  title: string;
  category: ScoredTest["category"];
  severity: ScoredTest["severity"];
  affectedUrl: string;
  testResult: TestState;
  expected: string;
  observed: string;
  evidence: FindingEvidence[];
  explanation: {
    whatWasTested: string;
    whyItMatters: string;
    whatTheResultMeans: string;
    whatToVerify: string;
  };
  geoImplications: string;
  verificationMethod: string;
  /** Points this test lost, out of the 100-point ZGI (0 for unscored findings). */
  pointsLost: number;
  /** Known limits of this test that the reader should keep in mind. */
  limitations: string | null;
}
