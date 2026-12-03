import { analyzeSitemaps } from "../engine/sitemapAnalysis";
import { analyzeHttp } from "../engine/httpAnalysis";
import { clampCrawlPages, crawlSite, makeCrawlSeed } from "../engine/siteCrawl";
import { analyzePageWeight } from "../engine/pageWeight";
import { analyzeContentAccess } from "../engine/contentAccess";
import { analyzePageStructure } from "../engine/pageStructure";
import { analyzeSchemas } from "../engine/schemaAnalysis";
import { analyzeAccessibility, type AxTree } from "../engine/accessibilityAnalysis";
import { analyzeLlmsLinks, checkMarkdownNegotiation, checkApiCatalog } from "../engine/llmsAnalysis";
import type { EngineExtras } from "../engine/zgiEngine";
import type { ForensicData } from "../engine/types";

/** Highest page count the CLI accepts. It runs on the user's computer, so the website's cap of 50 does not apply. */
export const CLI_MAX_PAGES = 10_000;
export const CLI_DEFAULT_PAGES = 500;

export interface ExtrasInput {
  finalUrl: string;
  /** The page as the server sent it. */
  html: string;
  /** The page after JavaScript ran, when a local browser was used (--browser). */
  renderedHtml?: string | null;
  /** The browser's accessibility tree, when a local browser was used. */
  axTree?: AxTree | null;
  forensic: ForensicData;
  /** false for --no-probe: no extra requests are made, those measurements stay null. */
  network: boolean;
  maxPages?: number;
  /** Receives each crawled HTML page (so the CLI can run the page-level tests on it). */
  onPage?: (page: { url: string; html: string }) => void | Promise<void>;
  /** Return true to leave a URL out of the crawl (robots.txt disallows it for our crawler). */
  skipUrl?: (url: string) => boolean;
  /** Pause after each crawl request, in ms. */
  delayMs?: number;
  /** Wall-time budget of the crawl, in ms. */
  timeBudgetMs?: number;
}

/**
 * Builds every measurement the website's audit builds (same functions, same inputs), so a score from
 * the command line is computed from the same observations. Every key of EngineExtras is always
 * present; a measurement that was not made is null, which the engine reports as "not verified".
 */
export async function buildExtras(i: ExtrasInput): Promise<EngineExtras> {
  const origin = new URL(i.finalUrl).origin;
  const allowUrl = async () => true;
  const net = i.network;
  const [sitemap, http, llms, mdNeg, apiCatalog, crawl] = await Promise.all([
    net ? analyzeSitemaps(origin, i.forensic.robots.sitemapsFound, { allowUrl }).catch(() => null) : null,
    net ? analyzeHttp(i.finalUrl, { allowUrl }).catch(() => null) : null,
    net && i.forensic.llmsTxt?.status === 200 ? analyzeLlmsLinks(origin, i.forensic.llmsTxt.rawText ?? null, { allowUrl }).catch(() => null) : null,
    net ? checkMarkdownNegotiation(i.finalUrl, { allowUrl }).catch(() => null) : null,
    net ? checkApiCatalog(origin, { allowUrl }).catch(() => null) : null,
    net ? crawlSite(makeCrawlSeed(i.html, i.finalUrl), { allowUrl, skipUrl: i.skipUrl, maxFetch: clampCrawlPages(i.maxPages, CLI_MAX_PAGES), concurrency: 4, delayMs: i.delayMs ?? 100, timeBudgetMs: i.timeBudgetMs ?? 30 * 60_000, retries: 3, maxDiscovered: 250_000, onPage: i.onPage }).catch(() => null) : null,
  ]);
  const rendered = i.renderedHtml ?? null;
  return {
    sitemap,
    http,
    crawl,
    llms,
    mdNeg,
    apiCatalog,
    pageWeight: analyzePageWeight(rendered ?? i.html, rendered ? "rendered" : "served"),
    servedPageWeight: rendered ? analyzePageWeight(i.html, "served") : null,
    contentAccess: analyzeContentAccess({ servedHtml: i.html, renderedHtml: rendered }),
    structure: analyzePageStructure(rendered ?? i.html, i.finalUrl),
    accessibility: analyzeAccessibility(i.axTree ?? null, rendered ?? i.html),
    schema: analyzeSchemas(i.forensic.schemas, i.finalUrl),
  };
}
