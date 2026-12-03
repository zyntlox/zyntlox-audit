import { directiveProblems, headerValueForGoogle, parseRobotsDirectives, restrictions, validDirectiveDate } from "./robotsMeta";
import { CATEGORIES, CategoryKey, TEST_CATALOG, TestDef } from "./zgiTests";
import type { CategoryScore, CrawlerProbe, GeoScoring, ScoreCoverage, ScoredTest, TestState } from "./types";

/**
 * ZGI v2.0 scoring (roadmap Stage 4).
 *
 *   category score = Σ(weight × credit) ÷ Σ(weight)   over the scored tests that apply and were tested
 *   ZGI            = Σ(category weight × category score), renormalised if a category has no scorable test
 *
 * A test is scored only when it is applicable and produced a result. Inconclusive, not-tested and
 * not-applicable tests are left out of the denominator and shown in coverage, never counted as passed.
 * Weight-0 tests are reported but do not move the score.
 */

export const ZGI_VERSION = "3.7";

/** Statistic figures at which citability credit reaches 1. A documented product choice. */
export const STAT_FULL_AT = 5;

/** Google documents a robots.txt size limit of 500 kibibytes; content beyond it is ignored. */
export const ROBOTS_LIMIT_BYTES = 500 * 1024;

import type { SitemapAnalysis } from "./sitemapAnalysis";
import { formatTokens, PageWeight } from "./pageWeight";
import type { ContentAccess } from "./contentAccess";
import type { PageStructure } from "./pageStructure";
import type { AccessibilityAnalysis } from "./accessibilityAnalysis";
import type { LlmsAnalysis, MarkdownNegotiation, ApiCatalogCheck } from "./llmsAnalysis";
import type { OrgEntity, SchemaAnalysis } from "./schemaAnalysis";
import { hasNoindex, snippetOptOut } from "./htmlFacts";
import { median, type HttpAnalysis } from "./httpAnalysis";
import { crawlFacts, queryUrlFacts, shortUrl, variantKey, type SiteCrawl } from "./siteCrawl";

export interface RobotsObservation {
  state: "allowed" | "blocked" | "inconclusive";
  evidence: string;
}

export interface Observations {
  /** Address of the audited page (used to tell the home page from other pages). */
  pageUrl?: string | null;
  robots: Record<string, RobotsObservation>;
  /** Number of Sitemap: lines in robots.txt; null when robots.txt was not read. */
  sitemapCount: number | null;
  firstSitemap: string | null;
  probes: CrawlerProbe[] | null;
  tlsProtocol: string | null;
  servedOverHttp: boolean;
  hasOrganization: boolean;
  hasSameAs: boolean;
  hasFaq: boolean;
  statFigures: number;
  llmsStatus: number | null;
  /** HTTP status of robots.txt and its size in bytes; null/absent when it was not read. */
  robotsStatus?: number | null;
  robotsBytes?: number | null;
  /** Raw robots.txt text; null/absent when it was not read. */
  robotsText?: string | null;
  /** False when the page was fetched without running scripts: structured data added by scripts is invisible, so "none found" proves nothing. Defaults to true. */
  pageRendered?: boolean;
  /** Sitemap analysis; null when it was not run. */
  sitemap?: SitemapAnalysis | null;
  /** Page weight; null when it could not be measured. */
  pageWeight?: PageWeight | null;
  /** Served-versus-rendered content comparison; null when it was not measured. */
  contentAccess?: ContentAccess | null;
  /** Page structure facts; null when not measured. */
  structure?: PageStructure | null;
  /** Accessibility tree and ARIA markup facts; null when not measured. */
  accessibility?: AccessibilityAnalysis | null;
  /** Links found in /llms.txt and a health sample; null when not measured (no llms.txt, or the check did not run). */
  llms?: LlmsAnalysis | null;
  /** Result of one Accept: text/markdown request; null when it could not be made. */
  mdNeg?: MarkdownNegotiation | null;
  /** One request for /.well-known/api-catalog; null when it could not be made. */
  apiCatalog?: ApiCatalogCheck | null;
  /** JSON-LD inventory; null when not measured. */
  schema?: SchemaAnalysis | null;
  /** HTTP and server-response analysis; null when it was not run. */
  http?: HttpAnalysis | null;
  /** Bounded multi-page crawl; null when it was not run. */
  crawl?: SiteCrawl | null;
}

interface Result {
  state: TestState;
  credit: number | null;
  evidence: string;
}

const NOT_RENDERED = "None found in the served HTML. This page was fetched without running scripts, and scripts can add structured data, so absence is not proven.";
/** True when a redirect points at the probed address itself (ignoring host case, a trailing slash, query and fragment): that is not a redirect to another page. */
function redirectsToSamePage(probeUrl: string, location: string): boolean {
  try {
    const norm = (u: URL) => `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, "")}`;
    return norm(new URL(probeUrl)) === norm(new URL(location, probeUrl));
  } catch { return false; }
}
/** Tests whose evidence comes from the page body (entity, citability, indexing tags, structure, accessibility). */
const BODY_TESTS = /^GEO-(3\d\d|401|6\d\d|7\d\d|9\d\d)-/;
const AX_MISSING = "The browser scrape did not return an accessibility tree for this page.";
const NOT_MEASURED = (evidence: string): Result => ({ state: "not_tested", credit: null, evidence });
const NA = (evidence: string): Result => ({ state: "not_applicable", credit: null, evidence });
/** The Organization entity to judge: the first one with a name, else the first. undefined = not measured, null = none. */
function primaryOrg(sc: SchemaAnalysis | null | undefined): OrgEntity | null | undefined {
  if (!sc) return undefined;
  return sc.organizations.find((x) => x.name) ?? sc.organizations[0] ?? null;
}
const fail = (evidence: string): Result => ({ state: "fail", credit: 0, evidence });
const pass = (evidence: string): Result => ({ state: "pass", credit: 1, evidence });
/** Zyntlox judgement limits for the retrieval-structure and query-URL tests (all informational). */
export const TEXT_BLOCK_MAX_WORDS = 300;
export const ANSWER_MIN_WORDS = 20;
export const ANSWER_MAX_WORDS = 100;
export const QUERY_URL_MIN_COUNT = 5;
export const QUERY_URL_MIN_SHARE = 0.2;

/** Up to three examples, then a count of the rest. */
const examples = (items: string[]): string => items.slice(0, 3).join("; ") + (items.length > 3 ? `; and ${items.length - 3} more` : "");

function evaluate(def: TestDef, o: Observations): Result {
  if (def.token) {
    const r = o.robots[def.token];
    if (!r) return { state: "not_tested", credit: null, evidence: "robots.txt was not evaluated." };
    if (r.state === "inconclusive") return { state: "inconclusive", credit: null, evidence: r.evidence };
    return r.state === "allowed" ? pass(r.evidence) : fail(r.evidence);
  }

  switch (def.id) {
    case "GEO-120-SIMULATED-ACCESS": {
      if (!o.probes || o.probes.length === 0) return { state: "not_tested", credit: null, evidence: "The simulated crawler requests were not run." };
      const scoredTokens = new Set(TEST_CATALOG.filter((t) => t.token && t.weight > 0).map((t) => t.token));
      const rows = o.probes.filter((p) => scoredTokens.has(p.token));
      // A crawler already blocked by robots.txt is counted there, not again here.
      const considered = rows.filter((p) => p.robots.state !== "blocked");
      const decisive = considered.filter((p) => ["Accessible", "Redirected", "Blocked by server/CDN"].includes(p.status));
      const refused = decisive.filter((p) => p.status === "Blocked by server/CDN");
      const skipped = considered.filter((p) => !decisive.includes(p));
      const note = skipped.length ? ` Not counted (HTTP error or inconclusive): ${skipped.map((p) => p.name).join(", ")}.` : "";
      if (decisive.length === 0) return { state: "inconclusive", credit: null, evidence: `No crawler request gave a decisive answer.${note}` };
      if (refused.length === 0) return { state: "pass", credit: 1, evidence: `${decisive.length} crawler request(s) answered like a browser.${note}` };
      const credit = 1 - refused.length / decisive.length;
      return {
        state: credit === 0 ? "fail" : "warn",
        credit,
        evidence: `${refused.map((p) => `${p.name} (HTTP ${p.httpStatus} vs browser HTTP ${p.controlStatus})`).join(", ")} refused while a browser was served.${note}`,
      };
    }
    case "GEO-501-TLS": {
      if (o.servedOverHttp) return fail("The page was requested over plain HTTP; no TLS handshake took place.");
      if (!o.tlsProtocol) return { state: "inconclusive", credit: null, evidence: "The TLS protocol was not reported by the fetcher." };
      if (/^TLS 1\.[23]$/.test(o.tlsProtocol)) return pass(`Protocol: ${o.tlsProtocol}`);
      return { state: "warn", credit: 0.5, evidence: `Protocol: ${o.tlsProtocol} (older than TLS 1.2)` };
    }
    case "GEO-502-TLS-CERT": {
      const h = o.http;
      if (!h) return { state: "not_tested", credit: null, evidence: "The HTTP analysis was not run." };
      if (o.servedOverHttp || (h.finalUrl && !h.finalUrl.startsWith("https:"))) return { state: "not_applicable", credit: null, evidence: "The page is not served over HTTPS (counted by GEO-501)." };
      if (!h.cert) return { state: "inconclusive", credit: null, evidence: "The certificate could not be read." };
      if (!h.cert.authorized) return fail(`The certificate is not trusted: ${h.cert.authorizationError ?? "unknown reason"}.`);
      if (h.cert.daysLeft !== null && h.cert.daysLeft < 0) return fail(`The certificate expired ${-h.cert.daysLeft} day(s) ago.`);
      if (h.cert.daysLeft !== null && h.cert.daysLeft < 14) return { state: "warn", credit: 0.5, evidence: `The certificate is trusted but expires in ${h.cert.daysLeft} day(s) (${h.cert.validTo?.slice(0, 10)}).` };
      return pass(`Trusted certificate${h.cert.issuer ? ` issued by ${h.cert.issuer}` : ""}${h.cert.daysLeft !== null ? `, ${h.cert.daysLeft} days left` : ""}.`);
    }
    case "GEO-503-HTTPS-REDIRECT": {
      const h = o.http;
      if (!h) return { state: "not_tested", credit: null, evidence: "The HTTP analysis was not run." };
      const p = h.httpProbe;
      if (!p) return { state: "not_tested", credit: null, evidence: "Plain HTTP was not probed." };
      if (!p.reached) return { state: "not_applicable", credit: null, evidence: "Plain HTTP (port 80) did not answer; the site appears to be HTTPS-only." };
      if (p.reachedHttps) {
        return p.firstStatus === 301 || p.firstStatus === 308
          ? pass(`http:// answers HTTP ${p.firstStatus} and ends on HTTPS.`)
          : { state: "warn", credit: 0.5, evidence: `http:// reaches HTTPS through a temporary redirect (HTTP ${p.firstStatus}); a permanent redirect (301/308) is preferred.` };
      }
      if (p.finalStatus !== null && p.finalStatus >= 200 && p.finalStatus < 300) return fail(`http:// returned HTTP ${p.finalStatus} without redirecting to HTTPS.`);
      return { state: "inconclusive", credit: null, evidence: `http:// ended with HTTP ${p.finalStatus} and never reached HTTPS; the result is unclear.` };
    }
    case "GEO-504-REDIRECT-CHAIN": {
      const h = o.http;
      if (!h) return { state: "not_tested", credit: null, evidence: "The HTTP analysis was not run." };
      if (h.chainOutcome === "loop") return fail("The redirects loop back to a URL already visited.");
      if (h.chainOutcome === "too_many") return fail("More than 8 redirects before a final response.");
      if (h.chainOutcome !== "ok") return { state: "inconclusive", credit: null, evidence: `The redirect chain could not be followed (${h.chainOutcome}).` };
      const n = h.redirectCount;
      const route = h.chain.map((x) => `${x.status}`).join(" -> ");
      if (n <= 1) return pass(n === 0 ? "No redirect: the page answered directly." : `1 redirect (${route}).`);
      return n === 2 ? { state: "warn", credit: 0.5, evidence: `2 redirects (${route}).` } : { state: "fail", credit: 0, evidence: `${n} redirects (${route}).` };
    }
    case "GEO-505-PAGE-RESPONSE": {
      const h = o.http;
      if (!h) return { state: "not_tested", credit: null, evidence: "The HTTP analysis was not run." };
      if (h.chainOutcome !== "ok" || h.finalStatus === null) return { state: "inconclusive", credit: null, evidence: `No final response was received (${h.chainOutcome}).` };
      const s = h.finalStatus;
      if (s === 403 || s === 429) return { state: "inconclusive", credit: null, evidence: `HTTP ${s} to an ordinary browser request: this may be our request being refused (see GEO-120 for crawler-specific access).` };
      if (s >= 400) return fail(`HTTP ${s} at ${h.finalUrl}.`);
      if (s >= 300) return fail(`HTTP ${s} with no usable redirect target.`);
      if (/html|xhtml/i.test(h.contentType ?? "")) return pass(`HTTP ${s}, ${h.contentType}.`);
      return { state: "warn", credit: 0.5, evidence: `HTTP ${s} but the content type is ${h.contentType ?? "missing"}, not HTML.` };
    }
    case "GEO-506-RESPONSE-TIME": {
      const h = o.http;
      if (!h) return { state: "not_tested", credit: null, evidence: "The HTTP analysis was not run." };
      const m = median(h.latencySamplesMs);
      if (m === null) return { state: "inconclusive", credit: null, evidence: "No timing could be measured." };
      const evidence = `Median ${m} ms to first byte (${h.latencySamplesMs.join(", ")} ms), measured from our server.`;
      return m <= 800 ? pass(evidence) : m <= 1800 ? { state: "warn", credit: 0.5, evidence } : fail(evidence);
    }
    case "GEO-507-COMPRESSION": {
      const h = o.http;
      if (!h) return { state: "not_tested", credit: null, evidence: "The HTTP analysis was not run." };
      if (h.chainOutcome !== "ok" || h.finalStatus === null || h.finalStatus >= 400) return { state: "not_applicable", credit: null, evidence: "There was no successful response to inspect." };
      if (/^(gzip|br|zstd|deflate)\b/i.test(h.contentEncoding ?? "")) return pass(`Content-Encoding: ${h.contentEncoding}.`);
      if (h.contentLength === null && !h.contentEncoding) return { state: "not_applicable", credit: null, evidence: "No Content-Encoding and the response size is unknown (chunked), so the benefit cannot be judged." };
      if (h.contentLength !== null && h.contentLength < 1024) return { state: "not_applicable", credit: null, evidence: `The response is ${h.contentLength} bytes; compression would not matter.` };
      return fail("No compression Content-Encoding on an HTML response of 1 KB or more.");
    }
    case "GEO-508-CACHE-HEADERS": {
      const h = o.http;
      if (!h) return { state: "not_tested", credit: null, evidence: "The HTTP analysis was not run." };
      if (h.chainOutcome !== "ok" || h.finalStatus === null) return { state: "not_applicable", credit: null, evidence: "There was no response to inspect." };
      const found = [h.cacheControl && `Cache-Control: ${h.cacheControl}`, h.etag && "ETag", h.lastModified && "Last-Modified"].filter(Boolean);
      return found.length ? pass(`The response carries ${found.join("; ")}.`) : fail("The response carries none of Cache-Control, ETag or Last-Modified.");
    }
    case "GEO-509-ROBOTS-SIZE": {
      const status = o.robotsStatus;
      if (status === undefined || status === null) return NOT_MEASURED("robots.txt was not read.");
      if (status >= 400 && status < 500) return NA(`robots.txt answered HTTP ${status}, so there is no file to measure.`);
      if (status !== 200 || o.robotsBytes === undefined || o.robotsBytes === null) return NOT_MEASURED(`robots.txt could not be read (HTTP ${status}).`);
      const kib = Math.round((o.robotsBytes / 1024) * 10) / 10;
      return o.robotsBytes <= ROBOTS_LIMIT_BYTES
        ? pass(`robots.txt is ${kib} KiB (Google documents a limit of 500 KiB).`)
        : fail(`robots.txt is ${kib} KiB. Google documents a limit of 500 KiB and ignores content after it.`);
    }
    case "GEO-510-404-HANDLING": {
      const h = o.http;
      if (!h || !h.notFoundProbe) return { state: "not_tested", credit: null, evidence: "The 404 probe was not run." };
      const n = h.notFoundProbe;
      if (n.outcome !== "ok" || n.status === null) return NOT_MEASURED(`The probe request did not complete (${n.outcome}).`);
      if (n.status === 404 || n.status === 410) return pass(`A made-up path answered HTTP ${n.status}.`);
      if (n.status >= 200 && n.status < 300) return fail(`A made-up path answered HTTP ${n.status} instead of 404. Google calls this a soft 404.`);
      if (n.status >= 300 && n.status < 400 && n.followed && n.followed.finalStatus !== null) {
        const fs = n.followed.finalStatus;
        const via = `A made-up path answered HTTP ${n.status} and, after ${n.followed.hops} redirect(s), HTTP ${fs} at ${n.followed.finalUrl}`;
        if (fs === 404 || fs === 410) return pass(`${via}.`);
        if (fs >= 200 && fs < 300) return fail(`${via}, a live page instead of 404. Google calls this a soft 404.`);
        return { state: "inconclusive", credit: null, evidence: `${via}, which may come from a firewall rather than the site's 404 handling.` };
      }
      if (n.status >= 300 && n.status < 400 && n.location && redirectsToSamePage(n.url, n.location)) {
        return { state: "inconclusive", credit: null, evidence: `A made-up path answered HTTP ${n.status} and redirected to the same address (${n.location}), for example to add a slash or set a cookie. Redirects are not followed, so it is unknown whether that address then returns 404.` };
      }
      if (n.status >= 300 && n.status < 400) return fail(`A made-up path answered HTTP ${n.status} and redirected${n.location ? ` to ${n.location}` : ""} instead of returning 404. Google calls a redirect of missing pages to another page a soft 404 pattern.`);
      return { state: "inconclusive", credit: null, evidence: `The made-up path answered HTTP ${n.status}, which may come from a firewall rather than the site's 404 handling.` };
    }
    case "GEO-511-ROBOTS-AVAILABLE": {
      const status = o.robotsStatus;
      if (status === undefined || status === null) return NOT_MEASURED("robots.txt was not read.");
      return status >= 500 ? fail(`robots.txt answered HTTP ${status}. Google documents a 5xx answer as a temporary error that pauses its crawling.`) : pass(`robots.txt answered HTTP ${status}.`);
    }
    case "GEO-512-ROBOTS-CRAWL-DELAY": {
      if (o.robotsStatus !== 200 || o.robotsText == null) return o.robotsStatus === undefined || o.robotsStatus === null ? NOT_MEASURED("robots.txt was not read.") : NA("No robots.txt file was served, so there is no Crawl-delay line to find.");
      const n = o.robotsText.split(/\r?\n/).filter((l) => /^\s*crawl-delay\s*:/i.test(l)).length;
      return n === 0 ? pass("No Crawl-delay line in robots.txt.") : fail(`${n} Crawl-delay line(s) in robots.txt. Google documents that it does not support Crawl-delay; other crawlers may.`);
    }
    case "GEO-513-SITEMAP-ABSOLUTE": {
      if (o.robotsStatus !== 200 || o.robotsText == null) return o.robotsStatus === undefined || o.robotsStatus === null ? NOT_MEASURED("robots.txt was not read.") : NA("No robots.txt file was served.");
      const lines = o.robotsText.split(/\r?\n/).map((l) => /^\s*sitemap\s*:\s*(\S+)/i.exec(l)?.[1]).filter((v): v is string => !!v);
      if (lines.length === 0) return NA("robots.txt declares no sitemap.");
      const bad = lines.filter((v) => !/^https?:\/\//i.test(v));
      return bad.length === 0 ? pass(`${lines.length} Sitemap line(s), all full URLs.`) : fail(`${bad.length} of ${lines.length} Sitemap line(s) are not full URLs: ${bad.slice(0, 2).join(", ")}. Google documents that the sitemap URL must be fully qualified.`);
    }
    case "GEO-608-VIEWPORT": {
      if (!o.structure) return NOT_MEASURED("The page HTML was not measured.");
      if (o.structure.viewport === undefined) return NOT_MEASURED("The viewport was not read.");
      return o.structure.viewport ? pass(`Viewport: ${o.structure.viewport}.`) : fail("No meta viewport tag found in the page HTML.");
    }
    case "GEO-808-DUPLICATE-TITLES": {
      const c = o.crawl;
      if (!c) return NOT_MEASURED("The multi-page crawl was not run.");
      const groups = new Map<string, string[]>();
      for (const p of c.pages) {
        const title = p.isHtml && p.status >= 200 && p.status < 300 ? (p.title ?? "").replace(/\s+/g, " ").trim() : "";
        if (title) groups.set(title.toLowerCase(), [...(groups.get(title.toLowerCase()) ?? []), title]);
      }
      const titled = [...groups.values()].reduce((a, g) => a + g.length, 0);
      if (titled < 2) return NA("Fewer than two crawled pages have a title to compare.");
      const dup = [...groups.values()].filter((g) => g.length > 1);
      return dup.length === 0
        ? pass(`${titled} crawled pages, all with distinct titles.`)
        : fail(`${dup.length} title(s) shared by several pages, for example "${dup[0][0]}" on ${dup[0].length} pages.`);
    }
    case "GEO-301-ORG-SCHEMA":
      if (!o.hasOrganization && o.pageRendered === false) return { state: "inconclusive", credit: null, evidence: NOT_RENDERED };
      return o.hasOrganization ? pass("Organization structured data found.") : fail("No Organization structured data found.");
    case "GEO-302-SAMEAS":
      if (!o.hasOrganization) return { state: "not_applicable", credit: null, evidence: "No Organization entity declared; the missing entity is counted by GEO-301." };
      return o.hasSameAs ? pass("sameAs references found.") : fail("0 sameAs references found.");
    case "GEO-303-FAQ-SCHEMA":
      if (!o.hasFaq && o.pageRendered === false) return { state: "inconclusive", credit: null, evidence: NOT_RENDERED };
      return o.hasFaq ? pass("FAQPage structured data found.") : fail("No FAQPage structured data found.");
    case "GEO-201-LLMS-TXT":
      if (o.llmsStatus === null) return { state: "not_tested", credit: null, evidence: "/llms.txt was not checked." };
      return o.llmsStatus === 200 ? pass("/llms.txt returned HTTP 200.") : fail(`/llms.txt returned HTTP ${o.llmsStatus}.`);
    case "GEO-207-LLMS-LINKS": {
      if (o.llmsStatus === null) return NOT_MEASURED("/llms.txt was not checked.");
      if (o.llmsStatus !== 200) return NA("No /llms.txt is published, so there are no links to check.");
      const l = o.llms;
      if (!l) return NOT_MEASURED("The links in /llms.txt were not analysed.");
      if (l.linkCount === 0) return NA("/llms.txt contains no http(s) or site-relative links.");
      if (l.sample.length === 0) return NA(`/llms.txt lists ${l.linkCount} link(s), all on other sites; only links on the audited site are requested.`);
      const broken = l.sample.filter((s) => s.status === "broken");
      const redirected = l.sample.filter((s) => s.status === "redirected").length;
      const unclear = l.sample.filter((s) => s.status === "unclear").length;
      const ok = l.sample.filter((s) => s.status === "ok").length;
      const note = `${ok} of ${l.sample.length} sampled link(s) returned 2xx; ${redirected} redirected; ${unclear} unclear; ${broken.length} not found (404/410). ${l.linkCount} link(s) in the file.`;
      if (broken.length > 0) return fail(`${note} Not found: ${broken.slice(0, 3).map((b) => b.url).join(", ")}.`);
      if (unclear === l.sample.length) return { state: "inconclusive", credit: null, evidence: `${note} None could be confirmed.` };
      return pass(note);
    }
    case "GEO-208-MARKDOWN-NEGOTIATION": {
      const m = o.mdNeg;
      if (!m) return NOT_MEASURED("The Accept: text/markdown request could not be made.");
      if (m.httpStatus !== 200) return { state: "inconclusive", credit: null, evidence: `The page returned HTTP ${m.httpStatus} for the Markdown request, so negotiation could not be judged.` };
      if (!m.markdown) return fail(`The page answered an Accept: text/markdown request with ${m.contentType ?? "no Content-Type"}, not text/markdown.`);
      return m.varyAccept === false
        ? fail("The page returned text/markdown but its Vary header does not include Accept, so caches may serve the wrong version.")
        : pass("The page returned Content-Type: text/markdown for an Accept: text/markdown request.");
    }
    case "GEO-209-CONTENT-SIGNAL": {
      if (o.robotsText === null || o.robotsText === undefined) return NA("robots.txt could not be read, so Content-Signal lines could not be looked for.");
      const lines = o.robotsText.split(/\r?\n/).map((l) => /^\s*content-signal\s*:\s*(.*?)\s*(?:#.*)?$/i.exec(l)?.[1]).filter((v): v is string => v !== undefined);
      if (lines.length === 0) return fail("No Content-Signal line in robots.txt.");
      const valid = lines.filter((v) => v.split(",").every((p) => /^\s*[a-z-]+\s*=\s*(yes|no)\s*$/i.test(p)));
      return valid.length > 0 ? pass(`Content-Signal: ${valid.slice(0, 3).join(" | ")}`) : fail(`Content-Signal line(s) found but not in the documented form name=yes|no: ${lines.slice(0, 2).join(" | ")}`);
    }
    case "GEO-210-CONTENT-USAGE": {
      if (o.robotsText === null || o.robotsText === undefined) return NA("robots.txt could not be read, so Content-Usage lines could not be looked for.");
      const lines = o.robotsText.split(/\r?\n/).map((l) => /^\s*content-usage\s*:\s*(.*?)\s*(?:#.*)?$/i.exec(l)?.[1]).filter((v): v is string => v !== undefined && v !== "");
      return lines.length > 0 ? pass(`Content-Usage: ${lines.slice(0, 3).join(" | ")}`) : fail("No Content-Usage line in robots.txt.");
    }
    case "GEO-211-API-CATALOG": {
      const a = o.apiCatalog;
      if (!a) return NOT_MEASURED("The /.well-known/api-catalog request could not be made.");
      if (a.linkset) return pass("HTTP 200 with media type application/linkset+json.");
      if (a.httpStatus === 404 || a.httpStatus === 410) return fail(`/.well-known/api-catalog answered HTTP ${a.httpStatus}.`);
      if (a.httpStatus === 200) return fail(`/.well-known/api-catalog answered HTTP 200 with ${a.contentType ?? "no Content-Type"}, not application/linkset+json.`);
      return { state: "inconclusive", credit: null, evidence: `/.well-known/api-catalog answered HTTP ${a.httpStatus}, which may come from a firewall.` };
    }
    case "GEO-714-MAIN-CONTENT-SHARE": {
      const c = o.structure?.contentShare;
      if (!o.structure) return NOT_MEASURED("The page HTML was not analysed.");
      if (!c) return NOT_MEASURED("The page's main-content share was not measured.");
      if (!c.usedTag) return NA("The page has neither <main> nor <article>, so its main content cannot be isolated (GEO-707 reports the missing element).");
      const total = c.mainWords + c.boilerplateWords;
      if (total < 50) return NA(`Only ${total} words in the main and furniture regions together, too few to compare.`);
      const pctMain = Math.round((c.mainWords / total) * 100);
      const note = `${c.mainWords} words in <${c.usedTag}> against ${c.boilerplateWords} in <nav>, <header>, <footer> and <aside> outside it (${pctMain}% of those words are main content).`;
      return c.mainWords >= c.boilerplateWords ? pass(note) : fail(note);
    }
    case "GEO-310-JSONLD-GRAPH-REFS": {
      const sc = o.schema;
      if (!sc) return NOT_MEASURED("The structured data was not analysed.");
      if (!sc.graph || sc.graph.references === 0) return NA("The page's JSON-LD has no @id references to addresses on this site.");
      return sc.graph.unresolved.length === 0
        ? pass(`${sc.graph.references} same-site @id reference(s), all defined on the page.`)
        : fail(`${sc.graph.unresolved.length} @id reference(s) point to nodes not defined on the page: ${sc.graph.unresolved.slice(0, 3).join(", ")}.`);
    }
    case "GEO-202-SITEMAP-DIRECTIVE":
      if (o.sitemapCount === null) return { state: "not_tested", credit: null, evidence: "robots.txt was not read." };
      return o.sitemapCount > 0 ? pass(`Sitemap declared: ${o.firstSitemap}`) : fail("No Sitemap: line in robots.txt.");
    case "GEO-203-SITEMAP-VALID": {
      const m = o.sitemap;
      if (!m) return { state: "not_tested", credit: null, evidence: "The sitemap analysis was not run." };
      if (m.httpStatus === 0) return { state: "inconclusive", credit: null, evidence: `${m.sitemapUrl} could not be fetched (blocked, network error or timeout).` };
      if (m.source === "default" && m.httpStatus !== 200) return { state: "not_applicable", credit: null, evidence: "No sitemap is declared in robots.txt and none was found at /sitemap.xml; the missing declaration is counted by GEO-202." };
      if (m.httpStatus !== 200) return fail(`${m.sitemapUrl} returned HTTP ${m.httpStatus}.`);
      if (m.truncated) return { state: "inconclusive", credit: null, evidence: "The sitemap is too large to read in full, so its structure could not be checked." };
      if (m.xmlValid === false || m.kind === "unknown") return fail(`${m.sitemapUrl} is not a valid sitemap: ${m.xmlErrors[0] ?? "unknown problem"}.`);
      if (m.urlCount === 0 && m.kind === "index" && m.childrenRead === 0 && m.childrenFailed > 0) return { state: "inconclusive", credit: null, evidence: `${m.sitemapUrl} is a sitemap index, but none of its ${m.childrenFailed} child sitemap(s) could be fetched (blocked, network error or timeout), so its URLs could not be checked.` };
      if (m.urlCount === 0) return fail(m.kind === "index" && m.childrenRead === 0 ? `${m.sitemapUrl} is a sitemap index but none of its child sitemaps could be read (${m.childrenFailed} failed).` : `${m.sitemapUrl} is valid XML but lists no URLs.`);
      if (m.limitExceeded) return { state: "warn", credit: 0.5, evidence: `${m.urlCount} URLs found; a single sitemap file may hold at most 50,000.` };
      const what = m.kind === "index" ? `sitemap index with ${m.childSitemaps} child sitemap(s), ${m.childrenRead} read` : "URL set";
      return pass(`${m.sitemapUrl}: HTTP 200, well-formed ${what}, ${m.urlCount} URL(s).`);
    }
    case "GEO-204-SITEMAP-URLS": {
      const m = o.sitemap;
      if (!m) return { state: "not_tested", credit: null, evidence: "The sitemap analysis was not run." };
      if (m.httpStatus !== 200 || m.urlCount === 0 || m.truncated) return { state: "not_applicable", credit: null, evidence: "No readable sitemap URLs to sample (see GEO-203)." };
      if (m.sample.length === 0) return { state: "not_applicable", credit: null, evidence: `None of the ${m.urlCount} sitemap URLs is on the site's own host, so none was sampled.` };
      const n = (s: string) => m.sample.filter((x) => x.status === s).length;
      const ok = n("ok"), redirected = n("redirected"), broken = n("broken"), unclear = n("unclear");
      const decisive = ok + redirected + broken;
      const tail = (unclear ? ` ${unclear} unclear (not scored).` : "") + (m.offHostUrls ? ` ${m.offHostUrls} URL(s) on another host were not sampled.` : "");
      if (decisive === 0) return { state: "inconclusive", credit: null, evidence: `None of the ${m.sample.length} sampled URLs gave a decisive answer.${tail}` };
      const evidence = `Sampled ${m.sample.length} of ${m.urlCount} URL(s): ${ok} OK, ${redirected} redirected, ${broken} not found.${tail}`;
      const credit = ok / decisive;
      return { state: credit === 1 ? "pass" : credit === 0 ? "fail" : "warn", credit, evidence };
    }
    case "GEO-206-SITEMAP-LASTMOD-PLAUSIBLE": {
      const m = o.sitemap;
      if (!m) return NOT_MEASURED("The sitemap was not analysed.");
      const valid = m.lastmodValid ?? 0;
      if (m.lastmodTotal === 0 || valid < 2) return NA(valid < 2 && m.lastmodTotal > 0 ? "Fewer than 2 valid lastmod values, so plausibility cannot be judged." : "The sitemap has no lastmod values (the element is optional).");
      const future = m.lastmodFuture ?? 0;
      const days = m.lastmodDistinctDays ?? valid;
      const identical = valid >= 5 && days === 1;
      if (future === 0 && !identical) return pass(`${valid} valid lastmod value(s) on ${days} different day(s); none in the future.`);
      const parts = [future > 0 ? `${future} lastmod value(s) are in the future` : null, identical ? `all ${valid} lastmod values carry the same day` : null].filter(Boolean).join("; ");
      return fail(`${parts}. Google uses lastmod only if it is consistently and verifiably accurate.`);
    }
    case "GEO-205-SITEMAP-LASTMOD": {
      const m = o.sitemap;
      if (!m) return { state: "not_tested", credit: null, evidence: "The sitemap analysis was not run." };
      if (m.httpStatus !== 200 || m.urlCount === 0 || m.truncated) return { state: "not_applicable", credit: null, evidence: "No readable sitemap URLs to check (see GEO-203)." };
      if (m.lastmodTotal === 0) return { state: "not_applicable", credit: null, evidence: "The sitemap has no lastmod values (the element is optional)." };
      const valid = m.lastmodTotal - m.lastmodInvalid;
      const credit = valid / m.lastmodTotal;
      const evidence = `${m.lastmodTotal} lastmod value(s) checked, ${m.lastmodInvalid} not valid W3C Datetime.`;
      return { state: credit === 1 ? "pass" : credit === 0 ? "fail" : "warn", credit, evidence };
    }
    // ---- structured data and entity (JSON-LD) -------------------------------------------------
    case "GEO-304-JSONLD-VALID": {
      const sc = o.schema;
      if (!sc) return NOT_MEASURED("The structured data was not analysed.");
      if (sc.blocks === 0) return NA("No JSON-LD found on the page; its absence is counted by GEO-301.");
      if (sc.invalidBlocks === 0) return pass(`${sc.blocks} JSON-LD block(s), all valid JSON.`);
      const credit = (sc.blocks - sc.invalidBlocks) / sc.blocks;
      return { state: credit === 0 ? "fail" : "warn", credit, evidence: `${sc.invalidBlocks} of ${sc.blocks} JSON-LD block(s) could not be parsed as JSON.` };
    }
    case "GEO-305-ORG-PROPERTIES": {
      const org = primaryOrg(o.schema);
      if (org === undefined) return NOT_MEASURED("The structured data was not analysed.");
      if (org === null) return NA("No Organization entity found; its absence is counted by GEO-301.");
      const have = [org.name && "name", org.url && "url", org.logo && "logo"].filter(Boolean) as string[];
      const missing = ["name", "url", "logo"].filter((p) => !have.includes(p));
      const credit = have.length / 3;
      const evidence = missing.length === 0 ? "The Organization declares name, url and logo." : `The Organization declares ${have.join(", ") || "none of name, url, logo"}; missing: ${missing.join(", ")}.`;
      return { state: credit === 1 ? "pass" : credit === 0 ? "fail" : "warn", credit, evidence };
    }
    case "GEO-306-ENTITY-ID": {
      const org = primaryOrg(o.schema);
      if (org === undefined) return NOT_MEASURED("The structured data was not analysed.");
      if (org === null) return NA("No Organization entity found.");
      return org.id ? pass(`The Organization has @id ${org.id}.`) : fail("The Organization entity has no @id.");
    }
    case "GEO-307-ENTITY-CONSISTENCY": {
      const sc = o.schema;
      if (!sc) return NOT_MEASURED("The structured data was not analysed.");
      if (sc.organizations.length === 0) return NA("No Organization entity found.");
      if (sc.distinctOrganizations <= 1) return pass(`${sc.organizations.length} Organization mention(s), one distinct entity.`);
      const seenKeys = new Set<string>();
      const entities = sc.organizations.filter((x) => {
        const k = (x.id ?? x.name ?? "").toLowerCase();
        if (!k || seenKeys.has(k)) return false;
        seenKeys.add(k);
        return true;
      });
      const nameCount = new Map<string, number>();
      for (const e of entities) nameCount.set(e.name ?? "", (nameCount.get(e.name ?? "") ?? 0) + 1);
      const labels = entities.map((e) => {
        const n = e.name ?? e.id ?? "(unnamed)";
        return e.name && e.id && (nameCount.get(e.name) ?? 0) > 1 ? `${n} (${e.id})` : n;
      });
      return fail(`${sc.distinctOrganizations} distinct Organization entities: ${examples(labels)}.`);
    }
    case "GEO-308-SCHEMA-TYPES": {
      const sc = o.schema;
      if (!sc) return NOT_MEASURED("The structured data was not analysed.");
      if (sc.types.length === 0) return NA("No schema.org types found in JSON-LD.");
      return pass(`Types found: ${sc.types.slice(0, 8).map((t) => (t.count > 1 ? `${t.type} (${t.count})` : t.type)).join(", ")}${sc.types.length > 8 ? `, and ${sc.types.length - 8} more` : ""}.`);
    }
    // ---- technical discoverability ------------------------------------------------------------
    case "GEO-604-CANONICAL": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      const c = s.canonical;
      if (!c) return { state: "warn", credit: 0.5, evidence: "No <link rel=\"canonical\"> found; search engines will choose the preferred URL themselves." };
      if (c.resolved === null) return { state: "warn", credit: 0.5, evidence: `The canonical value "${c.href}" is not a valid URL.` };
      if (c.sameHost === false) return fail(`The canonical URL points to another site: ${c.resolved}.`);
      if (c.sameAsPage) return pass(`Canonical URL matches the page: ${c.resolved}.`);
      return { state: "warn", credit: 0.5, evidence: `The canonical URL is a different URL of this site: ${c.resolved}. This is correct only if that page is the preferred version.` };
    }
    case "GEO-605-NOINDEX": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      const header = o.http ? o.http.xRobotsTag : null;
      if (hasNoindex(s.metaRobots)) return fail(`The meta robots tag says "${s.metaRobots}".`);
      if (header && hasNoindex(header)) return fail(`The X-Robots-Tag response header says "${header}".`);
      const where = o.http ? "meta robots tag and X-Robots-Tag header" : "meta robots tag (the X-Robots-Tag header was not measured)";
      return pass(`No noindex or none directive in the ${where}.`);
    }
    case "GEO-606-SNIPPET-CONTROLS": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      const meta = snippetOptOut(s.metaRobots);
      if (meta) return fail(`The meta robots tag says "${s.metaRobots}" (${meta}).`);
      const header = o.http ? o.http.xRobotsTag : null;
      const fromHeader = snippetOptOut(header);
      if (fromHeader) return fail(`The X-Robots-Tag response header says "${header}" (${fromHeader}).`);
      const where = o.http ? "meta robots tag and X-Robots-Tag header" : "meta robots tag (the X-Robots-Tag header was not measured)";
      return pass(`No nosnippet or max-snippet:0 directive in the ${where}.`);
    }
    case "GEO-607-HREFLANG": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      const h = s.hreflang;
      if (!h) return NA("No hreflang annotations in the page HTML (they can also be sent in an HTTP Link header or an XML sitemap, which are not read).");
      const problems: string[] = [];
      if (h.invalid.length) problems.push(`malformed code${h.invalid.length === 1 ? "" : "s"}: ${h.invalid.slice(0, 5).join(", ")}`);
      if (h.reservedRegion.length) problems.push(`region code Google ignores: ${h.reservedRegion.slice(0, 5).join(", ")}`);
      if (!h.selfReference) problems.push("the page does not list itself");
      if (h.conflicts.length) problems.push(`one code points to different URLs: ${h.conflicts.slice(0, 5).join(", ")}`);
      const base = `${h.count} hreflang annotation${h.count === 1 ? "" : "s"}${h.xDefault ? " including x-default" : ", no x-default"}`;
      return problems.length ? fail(`${base}; ${problems.join("; ")}.`) : pass(`${base}; every code is well formed and the page lists itself.`);
    }
    // ---- content structure ---------------------------------------------------------------------
    case "GEO-702-TITLE": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      return s.title ? pass(`Title: "${s.title.slice(0, 120)}" (${s.title.length} characters).`) : fail("The page has no <title> or it is empty.");
    }
    case "GEO-703-META-DESC": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      return s.metaDescription ? pass(`Meta description present (${s.metaDescription.length} characters).`) : fail("The page has no meta description.");
    }
    case "GEO-704-H1": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      if (s.h1Count === 1) return pass(`One H1: "${(s.h1Text[0] ?? "").slice(0, 100)}".`);
      if (s.h1Count === 0) return fail(s.emptyH1Count ? "The page has an H1, but it is empty." : "The page has no H1.");
      return { state: "warn", credit: 0.5, evidence: `${s.h1Count} H1 headings found (HTML allows this; one clear main heading is simpler to read).` };
    }
    case "GEO-705-HEADINGS": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      if (s.headingCount === 0) return fail("No headings (h1 to h6) found.");
      if (s.emptyHeadings === 0 && s.headingSkips === 0) return pass(`${s.headingCount} headings, none empty, no skipped levels.`);
      return fail(`${s.headingCount} headings: ${s.emptyHeadings} empty, ${s.headingSkips} place(s) where a level is skipped.`);
    }
    case "GEO-706-IMAGE-ALT": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      if (s.images.total === 0) return NA("The page has no <img> elements.");
      const missing = s.images.total - s.images.withAltAttribute;
      return missing === 0 ? pass(`All ${s.images.total} images have an alt attribute (${s.images.emptyAlt} empty, for decorative images).`) : fail(`${missing} of ${s.images.total} images have no alt attribute.`);
    }
    case "GEO-707-SEMANTIC-HTML": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      const found = (Object.entries(s.semantic) as [string, boolean][]).filter(([, v]) => v).map(([k]) => `<${k}>`);
      const list = found.length ? found.join(", ") : "none";
      return s.semantic.main || s.semantic.article ? pass(`Semantic elements found: ${list}.`) : fail(`Neither <main> nor <article> found. Semantic elements found: ${list}.`);
    }
    case "GEO-708-LINK-TEXT": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      // When the browser's accessibility tree was read, its names are used: they include aria-label,
      // aria-labelledby and image alt, which a plain read of the HTML text misses.
      const tree = o.accessibility?.tree;
      if (tree) {
        if (tree.links.total === 0) return NA("The accessibility tree has no links.");
        const treeBad = tree.links.unnamed + tree.genericLinks;
        const treeCounts = `${tree.links.total} links in the browser's accessibility tree`;
        return treeBad === 0 ? pass(`${treeCounts}; none with generic or empty names.`) : fail(`${treeCounts}: ${tree.genericLinks} with a generic name, ${tree.links.unnamed} with no name.`);
      }
      if (s.links.total === 0) return NA("The page has no links.");
      const bad = s.links.genericText + s.links.emptyText;
      const counts = `${s.links.total} links (${s.links.internal} internal, ${s.links.external} external)`;
      return bad === 0 ? pass(`${counts}; none with generic or empty text.`) : fail(`${counts}: ${s.links.genericText} with generic text, ${s.links.emptyText} with no text.`);
    }
    case "GEO-901-AX-BUTTON-NAMES":
    case "GEO-902-AX-LINK-NAMES":
    case "GEO-903-AX-FORM-LABELS": {
      const t = o.accessibility?.tree;
      if (!t) return NOT_MEASURED(AX_MISSING);
      const [group, noun] = def.id === "GEO-901-AX-BUTTON-NAMES" ? [t.buttons, "buttons"] : def.id === "GEO-902-AX-LINK-NAMES" ? [t.links, "links"] : [t.fields, "form fields"];
      if (group.total === 0) return NA(`The accessibility tree has no ${noun}.`);
      const named = group.total - group.unnamed;
      return group.unnamed === 0 ? pass(`${named} of ${group.total} ${noun} have a name.`) : fail(`${group.unnamed} of ${group.total} ${noun} have no accessible name (${named} are named).`);
    }
    case "GEO-904-AX-GENERIC-NAMES": {
      const t = o.accessibility?.tree;
      if (!t) return NOT_MEASURED(AX_MISSING);
      if (t.buttons.total - t.buttons.unnamed + t.links.total - t.links.unnamed === 0) return NA("The accessibility tree has no named buttons or links.");
      return t.genericNames.count === 0 ? pass("No button or link has a generic name.") : fail(`${t.genericNames.count} with a generic name: ${t.genericNames.examples.join(", ")}.`);
    }
    case "GEO-905-AX-MAIN-LANDMARK": {
      const t = o.accessibility?.tree;
      if (!t) return NOT_MEASURED(AX_MISSING);
      if (t.main === 1) return pass(`One main landmark (also ${t.landmarks.navigation} navigation, ${t.landmarks.banner} banner, ${t.landmarks.contentinfo} contentinfo).`);
      return fail(t.main === 0 ? "No main landmark in the accessibility tree." : `${t.main} main landmarks in the accessibility tree; a page should have one.`);
    }
    case "GEO-906-AX-HEADING-LEVELS": {
      const t = o.accessibility?.tree;
      if (!t) return NOT_MEASURED(AX_MISSING);
      if (t.headings.total === 0) return NA("The accessibility tree has no headings.");
      const h = t.headings;
      return h.unnamed === 0 && h.skips === 0 ? pass(`${h.total} headings, all named, no skipped levels.`) : fail(`${h.total} headings: ${h.unnamed} unnamed, ${h.skips} skipped level(s).`);
    }
    case "GEO-907-AX-DUPLICATE-NAMES": {
      const t = o.accessibility?.tree;
      if (!t) return NOT_MEASURED(AX_MISSING);
      if (t.links.total - t.links.unnamed === 0) return NA("The accessibility tree has no named links.");
      return t.duplicateLinkNames.count === 0 ? pass("No link name is used for different URLs.") : fail(`${t.duplicateLinkNames.count} link name(s) used for different URLs: ${t.duplicateLinkNames.examples.join("; ")}.`);
    }
    case "GEO-908-AX-DIALOGS": {
      const t = o.accessibility?.tree;
      if (!t) return NOT_MEASURED(AX_MISSING);
      if (t.dialogs.total === 0) return NA("No dialog is open in the accessibility tree.");
      return t.dialogs.unnamed === 0 ? pass(`${t.dialogs.total} dialog(s), all named.`) : fail(`${t.dialogs.unnamed} of ${t.dialogs.total} dialog(s) have no name.`);
    }
    case "GEO-910-ARIA-HIDDEN-FOCUSABLE":
    case "GEO-911-ARIA-BROKEN-REFS":
    case "GEO-912-ARIA-INVALID-ROLES":
    case "GEO-913-ARIA-CLICK-NO-ROLE": {
      const m = o.accessibility?.markup;
      if (!m) return NOT_MEASURED("The page HTML was not analysed.");
      const [b, ok, bad] =
        def.id === "GEO-910-ARIA-HIDDEN-FOCUSABLE" ? [m.ariaHiddenFocusable, "No focusable element has aria-hidden=\"true\".", "focusable element(s) with aria-hidden=\"true\""]
        : def.id === "GEO-911-ARIA-BROKEN-REFS" ? [m.brokenAriaRefs, "Every aria-labelledby and aria-describedby id exists.", "reference(s) to an id that does not exist"]
        : def.id === "GEO-912-ARIA-INVALID-ROLES" ? [m.invalidRoles, "Every role attribute holds a valid ARIA role.", "role attribute(s) with no valid ARIA role"]
        : [m.clickWithoutRole, "No onclick attribute on a non-interactive element without a role.", "non-interactive element(s) with onclick and no role"];
      return b.count === 0 ? pass(ok) : fail(`${b.count} ${bad}: ${b.examples.join(", ")}.`);
    }
    case "GEO-709-CONTENT-LENGTH": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      return s.wordCount >= 150 ? pass(`About ${s.wordCount.toLocaleString("en-US")} words of readable text.`) : fail(`About ${s.wordCount.toLocaleString("en-US")} words of readable text; that is very little.`);
    }
    // ---- entity and brand signals ----------------------------------------------------------------
    case "GEO-710-ABOUT-CONTACT": {
      const s = o.structure;
      if (!s) return NOT_MEASURED("The page HTML was not analysed.");
      if (s.aboutLink && s.contactLink) return pass(`About: ${s.aboutLink}. Contact: ${s.contactLink}.`);
      const missing = [!s.aboutLink && "About", !s.contactLink && "Contact"].filter(Boolean).join(" and ");
      return fail(`No link to a ${missing} page found on this page.`);
    }
    case "GEO-711-BRAND-CONSISTENCY": {
      const s = o.structure;
      const org = primaryOrg(o.schema);
      if (!s || org === undefined) return NOT_MEASURED("The page HTML or structured data was not analysed.");
      if (org === null || !org.name) return NA("No Organization name is declared.");
      const name = org.name.toLowerCase();
      const spots: [string, string | null][] = [["title", s.title], ["og:site_name", s.ogSiteName], ["H1", s.h1Text[0] ?? null]];
      const hits = spots.filter(([, v]) => v && v.toLowerCase().includes(name)).map(([k]) => k);
      return hits.length ? pass(`The name "${org.name}" appears in the ${hits.join(", ")}.`) : fail(`The name "${org.name}" does not appear in the title, og:site_name or H1.`);
    }
    case "GEO-712-TEXT-BLOCKS": {
      const t = o.structure?.textBlocks;
      if (!t) return NOT_MEASURED("The page HTML was not analysed.");
      if (t.sectionCount === 0) return NA("The page has no text to measure.");
      const top = t.longest[0];
      const where = top.heading ? `under "${top.heading.slice(0, 60)}"` : "before the first heading";
      const over = t.longest.filter((x) => x.words > TEXT_BLOCK_MAX_WORDS);
      if (over.length === 0) return pass(`${t.sectionCount} stretch(es) of text between headings; the longest is ${top.words} words, ${where}.`);
      return fail(`${over.length === t.longest.length ? "At least " : ""}${over.length} stretch(es) of text run over ${TEXT_BLOCK_MAX_WORDS} words without a heading; the longest is ${top.words} words, ${where}.`);
    }
    case "GEO-713-ANSWER-AFTER-H1": {
      const a = o.structure?.afterH1;
      if (o.structure === undefined || o.structure === null) return NOT_MEASURED("The page HTML was not analysed.");
      if (a === null || a === undefined) return NA("The page has no H1.");
      if (!a.found) return fail("No paragraph sits between the H1 and the next heading.");
      const quote = `"${a.text.slice(0, 80)}${a.text.length > 80 ? "…" : ""}"`;
      if (a.words >= ANSWER_MIN_WORDS && a.words <= ANSWER_MAX_WORDS) return pass(`The first paragraph after the H1 is ${a.words} words: ${quote}`);
      return fail(`The first paragraph after the H1 is ${a.words} words (the range checked is ${ANSWER_MIN_WORDS} to ${ANSWER_MAX_WORDS}): ${quote}`);
    }
    case "GEO-311-ARTICLE-DATES": {
      const sc = o.schema;
      if (!sc) return NOT_MEASURED("The structured data was not analysed.");
      if (sc.articles.length === 0) return NA("No Article, BlogPosting or NewsArticle structured data on this page.");
      const ISO = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
      const valid = (s: string | null | undefined) => !!s && ISO.test(s.trim()) && !Number.isNaN(Date.parse(s.trim().replace(" ", "T")));
      const hasTimeNoZone = (s: string) => /[T ]\d{2}:\d{2}/.test(s) && !/(Z|[+-]\d{2}:?\d{2})$/.test(s.trim());
      const label = (x: SchemaAnalysis["articles"][number]) => `${x.type}${x.headline ? ` "${x.headline.slice(0, 50)}"` : ""}`;
      const noPub = sc.articles.filter((x) => !valid(x.datePublished));
      if (noPub.length > 0) return fail(`${noPub.length} of ${sc.articles.length} article(s) have no valid datePublished (ISO 8601): ${noPub.slice(0, 3).map((x) => `${label(x)} = ${x.datePublished ?? "missing"}`).join("; ")}.`);
      const badMod = sc.articles.filter((x) => x.dateModified && (!valid(x.dateModified) || Date.parse(x.dateModified.replace(" ", "T")) < Date.parse((x.datePublished as string).replace(" ", "T"))));
      const noZone = sc.articles.filter((x) => hasTimeNoZone(x.datePublished as string) || (x.dateModified ? hasTimeNoZone(x.dateModified) : false));
      if (badMod.length > 0) return { state: "warn", credit: 0.5, evidence: `${badMod.length} article(s) have a dateModified that is not valid ISO 8601 or is earlier than datePublished: ${badMod.slice(0, 3).map((x) => `${label(x)} = ${x.dateModified}`).join("; ")}.` };
      if (noZone.length > 0) return { state: "warn", credit: 0.5, evidence: `${noZone.length} article(s) give a time without a timezone; Google recommends one, otherwise it assumes Googlebot's timezone.` };
      return pass(`${sc.articles.length} article(s), each with a valid datePublished${sc.articles.some((x) => x.dateModified) ? " and a consistent dateModified" : ""}.`);
    }
    case "GEO-609-CHARSET": {
      const m = o.structure?.markup;
      const headerCharset = o.http?.contentType ? /charset\s*=\s*"?([A-Za-z0-9_.:-]+)/i.exec(o.http.contentType)?.[1] ?? null : null;
      if (!m && !o.http) return NOT_MEASURED("Neither the page markup nor the response headers were analysed.");
      const meta = m?.charset;
      const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (headerCharset && meta?.value && norm(headerCharset) !== norm(meta.value)) return fail(`The Content-Type header says charset=${headerCharset} but <meta charset> says ${meta.value}. W3C advises that they agree.`);
      if (meta?.value && meta.withinFirst1024Bytes === false) return fail(`<meta charset="${meta.value}"> appears after the first 1024 bytes of the HTML, where browsers may no longer look for it.`);
      const value = headerCharset ?? meta?.value ?? null;
      if (!value) return m ? fail("No character encoding is declared in the Content-Type header or in a <meta charset> tag.") : { state: "inconclusive", credit: null, evidence: "The Content-Type header carries no charset, and the page markup was not analysed." };
      return norm(value) === "utf8" ? pass(`Encoding declared as ${value}${headerCharset ? " in the Content-Type header" : " by <meta charset> within the first 1024 bytes"}.`) : { state: "warn", credit: 0.5, evidence: `Encoding declared as ${value}; W3C recommends UTF-8.` };
    }
    case "GEO-610-DATA-NOSNIPPET": {
      const d = o.structure?.markup?.dataNosnippet;
      if (!o.structure) return NOT_MEASURED("The page HTML was not analysed.");
      if (!d) return NOT_MEASURED("data-nosnippet usage was not measured.");
      if (d.total === 0) return NA("The page does not use data-nosnippet.");
      return d.invalid.length > 0
        ? fail(`${d.total} element(s) carry data-nosnippet; it is not supported on: ${d.invalid.slice(0, 4).map((t) => `<${t}>`).join(", ")} (Google supports span, div and section).`)
        : pass(`${d.total} element(s) carry data-nosnippet, all span, div or section.`);
    }
    case "GEO-611-HTML-LANG": {
      if (!o.structure) return NOT_MEASURED("The page HTML was not analysed.");
      const lang = o.structure.lang?.trim() ?? "";
      if (!lang) return fail("The <html> element has no lang attribute.");
      return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(lang) ? pass(`<html lang="${lang}">`) : fail(`<html lang="${lang}"> is not a well-formed language tag.`);
    }
    case "GEO-612-CANONICAL-ABSOLUTE": {
      if (!o.structure) return NOT_MEASURED("The page HTML was not analysed.");
      const c = o.structure.canonical;
      if (!c) return NA("The page declares no canonical URL (GEO-604 covers presence).");
      return /^https?:\/\//i.test(c.href.trim()) ? pass(`The canonical URL is a full address: ${c.href.trim().slice(0, 120)}`) : fail(`The canonical href is "${c.href.trim().slice(0, 120)}", not a full address (Google advises absolute paths).`);
    }
    case "GEO-613-ROBOTS-META-VALID": {
      if (!o.structure) return NOT_MEASURED("The page HTML was not analysed.");
      const v = o.structure.metaRobots;
      if (!v) return NA("The page has no meta robots or googlebot tag.");
      const pr = directiveProblems(parseRobotsDirectives(v));
      const bad = [...pr.unknown.map((x) => `${x} (not a documented directive)`), ...pr.badValue.map((x) => `${x} (value not allowed)`)];
      if (bad.length > 0) return fail(`The meta robots tag says "${v}". Problem(s): ${examples(bad)}.`);
      const soft = [...pr.ignored.map((x) => `${x} (Google ignores it)`), ...pr.unlisted.map((x) => `${x} (not in Google's list)`)];
      if (soft.length > 0) return { state: "warn", credit: 0.5, evidence: `The meta robots tag says "${v}". Note: ${examples(soft)}.` };
      return pass(`The meta robots tag says "${v}"; every directive is one Google documents.`);
    }
    case "GEO-614-UNAVAILABLE-AFTER": {
      if (!o.structure) return NOT_MEASURED("The page HTML was not analysed.");
      const ua = parseRobotsDirectives(o.structure.metaRobots).unavailableAfter;
      if (ua === null) return NA("The meta robots tag does not use unavailable_after.");
      return validDirectiveDate(ua) ? pass(`unavailable_after: ${ua}`) : fail(`unavailable_after: ${ua} cannot be read as a date; Google ignores the rule without a valid date.`);
    }
    case "GEO-615-ROBOTS-CONFLICT": {
      if (!o.structure) return NOT_MEASURED("The page HTML was not analysed.");
      const meta = o.structure.metaRobots;
      const header = o.http ? o.http.xRobotsTag : null;
      if (!meta || !header) return NA(`Only one of the meta robots tag and the X-Robots-Tag header is present${o.http ? "" : " (the header was not measured)"}.`);
      const hv = headerValueForGoogle(header);
      const a = restrictions(parseRobotsDirectives(meta));
      const b = restrictions(parseRobotsDirectives(hv));
      const show = (x: Set<string>) => (x.size ? [...x].sort().join(", ") : "no restriction");
      const differs = [...a].some((x) => !b.has(x)) || [...b].some((x) => !a.has(x));
      return differs ? fail(`The meta robots tag sets ${show(a)} and the X-Robots-Tag header sets ${show(b)}. Google applies the most restrictive.`) : pass(`Both set ${show(a)}.`);
    }
    case "GEO-616-CRAWLABLE-LINKS": {
      if (!o.structure) return NOT_MEASURED("The page HTML was not analysed.");
      const a = o.structure.markup?.anchors;
      if (!a) return NOT_MEASURED("Link markup was not measured.");
      if (a.total === 0) return NA("The page has no <a> elements.");
      const bad = a.scriptOnly + a.javascriptHref;
      if (bad === 0) return pass(`${a.total} <a> element(s); none relies on a script instead of an href and none uses a javascript: href.`);
      return fail(`${bad} of ${a.total} <a> element(s) work only through a script (${a.scriptOnly} without href, ${a.javascriptHref} with a javascript: href): ${examples(a.samples)}.`);
    }
    case "GEO-617-OPEN-GRAPH": {
      if (!o.structure) return NOT_MEASURED("The page HTML was not analysed.");
      const found = o.structure.markup?.openGraph;
      if (!found) return NOT_MEASURED("Open Graph tags were not measured.");
      const need = ["title", "type", "image", "url"];
      const missing = need.filter((k) => !found.includes(k));
      if (missing.length === 0) return pass("og:title, og:type, og:image and og:url are all present.");
      return fail(found.length === 0 ? "No Open Graph tags found." : `Missing: ${missing.map((k) => `og:${k}`).join(", ")} (found: ${found.map((k) => `og:${k}`).join(", ")}).`);
    }
    case "GEO-618-TITLE-SINGLE": {
      if (!o.structure) return NOT_MEASURED("The page HTML was not analysed.");
      const n = o.structure.markup?.titleCount;
      if (n === undefined) return NOT_MEASURED("The number of <title> elements was not measured.");
      if (n === 0) return NA("The page has no <title> (GEO-702 covers that).");
      return n === 1 ? pass("One <title> element.") : fail(`${n} <title> elements found; the HTML Standard allows no more than one.`);
    }
    case "GEO-312-WEBSITE-SCHEMA": {
      const sc = o.schema;
      if (!sc) return NOT_MEASURED("The structured data was not analysed.");
      let isHome = false;
      try { const u = o.pageUrl ? new URL(o.pageUrl) : null; isHome = u !== null && (u.pathname === "/" || u.pathname === ""); } catch { isHome = false; }
      if (!o.pageUrl) return NOT_MEASURED("The address of the audited page was not given.");
      if (!isHome) return NA("This is not the home page; Google asks for WebSite structured data on the home page.");
      const ws = sc.websites ?? [];
      if (ws.length === 0) return fail(`No WebSite structured data on the home page.${o.pageRendered === false ? " " + NOT_RENDERED : ""}`);
      const ok = ws.find((w) => w.name && w.url);
      if (ok) return pass(`WebSite "${ok.name}" with url ${ok.url}.`);
      return fail(`WebSite structured data lacks ${ws.every((w) => !w.name) ? "name" : "url"} (Google lists name and url as required).`);
    }
    case "GEO-313-BREADCRUMB": {
      const sc = o.schema;
      if (!sc) return NOT_MEASURED("The structured data was not analysed.");
      const lists = sc.breadcrumbs ?? [];
      if (lists.length === 0) return NA("The page has no BreadcrumbList structured data.");
      const problems: string[] = [];
      lists.forEach((l, i) => {
        const tag = lists.length > 1 ? `List ${i + 1}: ` : "";
        if (l.items.length < 2) problems.push(`${tag}${l.items.length} item(s); Google needs at least two`);
        l.items.forEach((it, j) => {
          const miss = [it.position ? null : "position", it.name ? null : "name", it.hasItem || j === l.items.length - 1 ? null : "item"].filter(Boolean);
          if (miss.length) problems.push(`${tag}item ${j + 1} lacks ${miss.join(" and ")}`);
        });
      });
      return problems.length ? fail(`${examples(problems)}.`) : pass(`${lists.length} BreadcrumbList(s), each with at least two complete items.`);
    }
    case "GEO-309-AUTHOR-PERSON": {
      const sc = o.schema;
      if (!sc) return NOT_MEASURED("The structured data was not analysed.");
      if (sc.articles.length === 0) return NA("No Article, BlogPosting or NewsArticle structured data on this page.");
      const bad = sc.articles.filter((x) => x.authors.length === 0 || x.authors.some((a) => !a.name));
      const noLink = sc.articles.filter((x) => !bad.includes(x) && x.authors.some((a) => !a.url && a.sameAsCount === 0));
      const label = (x: SchemaAnalysis["articles"][number]) => `${x.type}${x.headline ? ` "${x.headline.slice(0, 50)}"` : ""}`;
      if (bad.length > 0) return fail(`${bad.length} of ${sc.articles.length} article(s) declare no named author: ${examples(bad.map(label))}.`);
      if (noLink.length > 0) return { state: "warn", credit: 0.5, evidence: `Every article names an author, but ${noLink.length} of ${sc.articles.length} author(s) have no url or sameAs link: ${examples(noLink.map(label))}.` };
      return pass(`${sc.articles.length} article(s), each with a named author and a url or sameAs link.`);
    }
    // ---- multi-page crawl (Stage 3) ----------------------------------------------------------------
    case "GEO-801-INTERNAL-LINKS": {
      const c = o.crawl;
      if (!c) return NOT_MEASURED("The multi-page crawl was not run.");
      const f = crawlFacts(c);
      if (f.checked === 0) return NA("The page has no internal links to follow.");
      const limit = c.truncated ? " (the crawl stopped at its limit)" : "";
      if (f.broken.length > 0) return fail(`${f.broken.length} of ${f.checked} internal link target(s) answered not found (404 or 410): ${examples(f.broken.map((p) => shortUrl(p.url)))}.${limit}`);
      const unclear = f.unclear ? `; ${f.unclear} gave no usable answer and are not counted` : "";
      return pass(`${f.checked} internal link target(s) checked${limit}; none answered 404 or 410${unclear}.`);
    }
    case "GEO-802-INTERNAL-REDIRECTS": {
      const c = o.crawl;
      if (!c) return NOT_MEASURED("The multi-page crawl was not run.");
      const f = crawlFacts(c);
      if (f.checked === 0) return NA("The page has no internal links to follow.");
      if (f.redirecting.length > 0) return fail(`${f.redirecting.length} of ${f.checked} internal link target(s) redirect: ${examples(f.redirecting.map((p) => `${shortUrl(p.url)} -> ${shortUrl(p.location ?? "")}`))}.`);
      return pass(`${f.checked} internal link target(s) checked; none redirect.`);
    }
    case "GEO-803-CANONICAL-CONSISTENCY": {
      const c = o.crawl;
      if (!c) return NOT_MEASURED("The multi-page crawl was not run.");
      const k = crawlFacts(c).canonical;
      if (k.pages === 0) return NA("No crawled page returned HTML.");
      const summary = `${k.pages} page(s): ${k.self} self-canonical, ${k.otherPage.length} point to another page on the site, ${k.otherSite.length} point to another site, ${k.missing} have no canonical.`;
      if (k.otherSite.length > 0) return fail(`${summary} Other site: ${examples(k.otherSite.map((p) => `${p.url} -> ${p.canonical}`))}.`);
      if (k.otherPage.length > 0 || k.missing > 0) return fail(`${summary}${k.otherPage.length ? ` Different page: ${examples(k.otherPage.map((p) => `${shortUrl(p.url)} -> ${shortUrl(p.canonical ?? "")}`))}.` : ""}`);
      return pass(`${summary}`);
    }
    case "GEO-804-DUPLICATE-URLS": {
      const c = o.crawl;
      if (!c) return NOT_MEASURED("The multi-page crawl was not run.");
      const urls = [...c.discoveredUrls, ...(o.sitemap?.locs ?? [])];
      const groups = crawlFacts({ ...c, discoveredUrls: urls }).duplicates;
      if (groups.length === 0) return pass(`${c.discovered} internal URL(s) seen; none appear under more than one spelling.`);
      return fail(`${groups.length} page(s) appear under more than one URL: ${examples(groups.map((g) => g.urls.join(" and ")))}.`);
    }
    case "GEO-807-QUERY-LINKS": {
      const c = o.crawl;
      if (!c) return NOT_MEASURED("The multi-page crawl was not run.");
      const q = queryUrlFacts(c);
      if (q.total === 0) return NA("The crawl found no internal URLs to count.");
      if (q.withParams.length === 0) return pass(`${q.total} internal URL(s) seen; none carries query parameters.`);
      const share = q.withParams.length / q.total;
      const names = q.params.slice(0, 4).map((x) => `${x.name} (${x.count})`).join(", ");
      const canon = q.fetched > 0
        ? ` Of ${q.fetched} such page(s) fetched: ${q.canonicalClean} declare a canonical URL without parameters, ${q.canonicalSelf} keep the parameters in the canonical, ${q.canonicalOther} name a different canonical with parameters, ${q.canonicalMissing} have no canonical.`
        : " None of them was fetched, so their canonicals were not checked.";
      const sample = c.truncated ? " The crawl saw only part of the site." : "";
      const base = `${q.withParams.length} of ${q.total} internal URL(s) carry query parameters (${names}), for example ${shortUrl(q.withParams[0])}.${canon}${sample}`;
      return q.withParams.length >= QUERY_URL_MIN_COUNT && share >= QUERY_URL_MIN_SHARE ? fail(base) : pass(base);
    }
    case "GEO-805-ORPHAN-PAGES": {
      const c = o.crawl;
      const locs = o.sitemap?.locs;
      if (!c) return NOT_MEASURED("The multi-page crawl was not run.");
      if (!o.sitemap || o.sitemap.httpStatus !== 200 || !locs || locs.length === 0) return NA("No readable sitemap with on-site URLs to compare.");
      if (c.truncated) return { state: "inconclusive", credit: null, evidence: `The crawl stopped after ${c.fetched} pages and the site has more, so a sitemap page that was not reached cannot be called unlinked.` };
      const f = crawlFacts(c);
      if (f.scriptDependent) return { state: "inconclusive", credit: null, evidence: "Some pages show almost no text without scripts, so links that scripts add were not seen." };
      const seen = new Set(c.discoveredKeys);
      const orphans = locs.filter((u) => !seen.has(variantKey(u)));
      if (orphans.length === 0) return pass(`All ${locs.length} sitemap URL(s) were found as links on the site.`);
      return fail(`${orphans.length} of ${locs.length} sitemap URL(s) were not linked from any page: ${examples(orphans)}.`);
    }
    case "GEO-806-SITEMAP-INDEXABLE": {
      const c = o.crawl;
      const locs = o.sitemap?.locs;
      if (!c) return NOT_MEASURED("The multi-page crawl was not run.");
      if (!o.sitemap || o.sitemap.httpStatus !== 200 || !locs || locs.length === 0) return NA("No readable sitemap with on-site URLs to compare.");
      const inMap = new Set(locs.map(variantKey));
      const pages = c.pages.filter((p) => p.status === 200 && p.isHtml && inMap.has(variantKey(p.url)));
      if (pages.length === 0) return NA("No page listed in the sitemap was fetched by the crawl.");
      const noindexed = pages.filter((p) => p.noindex);
      if (noindexed.length === 0) return pass(`${pages.length} sitemap page(s) checked; none carries noindex.`);
      return fail(`${noindexed.length} of ${pages.length} sitemap page(s) carry noindex: ${examples(noindexed.map((p) => shortUrl(p.url)))}.`);
    }
    case "GEO-602-INITIAL-HTML": {
      const c = o.contentAccess;
      if (!c || c.servedTextChars === null) return { state: "not_tested", credit: null, evidence: "The server's own HTML was not available to measure." };
      const shell = c.shellMarker ? ` An app shell marker was found: ${c.shellMarker}.` : "";
      if (c.servedShare !== null && c.renderedTextChars !== null) {
        const pct = Math.round(c.servedShare * 100);
        const counts = `The HTML the server sends holds ${c.servedTextChars.toLocaleString("en-US")} readable characters; the page after scripts ran holds ${c.renderedTextChars.toLocaleString("en-US")}`;
        const evidence = c.servedShare >= 0.995
          ? `${counts}. All of the page's text is already in the server's HTML.${shell}`
          : `${counts}. About ${pct}% of the text is in the server's HTML; the rest appears after scripts run.${shell}`;
        return c.servedShare >= 0.5 ? pass(evidence) : c.servedShare >= 0.1 ? { state: "warn", credit: 0.5, evidence } : fail(evidence);
      }
      // No browser rendering to compare with: only the served HTML can be judged, and no rendering means a small page may simply be small.
      const base = `${c.servedTextChars.toLocaleString("en-US")} readable characters in the HTML the server sends (no browser rendering was available to compare).`;
      if (c.shellMarker) return { state: "inconclusive", credit: null, evidence: `${base}${shell} The page may depend on JavaScript for its content.` };
      return c.servedTextChars >= 500 ? pass(base) : { state: "inconclusive", credit: null, evidence: `${base} That is little text; it may be a small page or one that depends on JavaScript.` };
    }
    case "GEO-601-PAGE-WEIGHT": {
      const w = o.pageWeight;
      if (!w) return { state: "not_tested", credit: null, evidence: "The page HTML was not available to measure." };
      const how = w.source === "rendered" ? "rendered page" : "served HTML";
      return pass(`${how} ≈ ${formatTokens(w.htmlTokens)} tokens (estimate); readable text ≈ ${formatTokens(w.textTokens)} tokens, ${Math.round(w.textShare * 100)}% of the HTML.`);
    }
    case "GEO-401-STAT-DENSITY": {
      const credit = Math.min(1, o.statFigures / STAT_FULL_AT);
      const evidence = `${o.statFigures} quantitative figure(s) found in the page text (full credit at ${STAT_FULL_AT}).`;
      return { state: credit >= 1 ? "pass" : credit === 0 ? "fail" : "warn", credit, evidence };
    }
  }
  return { state: "not_tested", credit: null, evidence: "No evaluator for this test." };
}

const SCORABLE: TestState[] = ["pass", "warn", "fail"];

export function scoreAudit(o: Observations): GeoScoring {
  // When the page itself was refused (401/403/429), what was read is a firewall's block page, not the
  // site. Tests that read the page body are then reported as not verified (and so left out of the score),
  // never failed on the block page's content. Site-level tests (robots.txt, sitemap, TLS, headers) are unaffected.
  const finalStatus = o.http?.chainOutcome === "ok" ? o.http.finalStatus : null;
  const pageRefused = finalStatus === 401 || finalStatus === 403 || finalStatus === 429;
  const evaluated = TEST_CATALOG.map((def) => {
    if (pageRefused && BODY_TESTS.test(def.id)) {
      return { def, r: { state: "inconclusive", credit: null, evidence: `The page itself answered HTTP ${finalStatus} to an ordinary browser request, so what was read is probably a firewall's block page, not the site's content. Not verified, not scored.` } as Result };
    }
    return { def, r: evaluate(def, o) };
  });

  // Category denominators: only tests that apply, were tested and carry weight.
  const catWeight = new Map<CategoryKey, number>();
  for (const { def, r } of evaluated) {
    if (def.weight > 0 && SCORABLE.includes(r.state)) {
      catWeight.set(def.category, (catWeight.get(def.category) ?? 0) + def.weight);
    }
  }
  const presentCategoryWeight = CATEGORIES.filter((c) => (catWeight.get(c.key) ?? 0) > 0).reduce((s, c) => s + c.weight, 0);
  const k = presentCategoryWeight > 0 ? 100 / presentCategoryWeight : 0;

  const tests: ScoredTest[] = evaluated.map(({ def, r }) => {
    const denom = catWeight.get(def.category) ?? 0;
    const cat = CATEGORIES.find((c) => c.key === def.category)!;
    const scored = def.weight > 0 && SCORABLE.includes(r.state) && denom > 0;
    const maxPoints = scored ? k * cat.weight * (def.weight / denom) : 0;
    return {
      id: def.id, key: def.key, category: def.category, name: def.name, severity: def.severity, weight: def.weight,
      state: r.state, credit: scored ? r.credit : null,
      points: scored ? maxPoints * (r.credit ?? 0) : 0, maxPoints, evidence: r.evidence,
    };
  });

  const categories: CategoryScore[] = CATEGORIES.map((c) => {
    const own = tests.filter((t) => t.category === c.key);
    const maxPoints = own.reduce((s, t) => s + t.maxPoints, 0);
    const points = own.reduce((s, t) => s + t.points, 0);
    return { key: c.key, label: c.label, weight: c.weight, score: maxPoints > 0 ? (points / maxPoints) * 100 : null, points, maxPoints };
  });

  const scoredTests = tests.filter((t) => t.weight > 0);
  const applicable = scoredTests.filter((t) => t.state !== "not_applicable");
  const count = (s: TestState) => scoredTests.filter((t) => t.state === s).length;
  const tested = applicable.filter((t) => SCORABLE.includes(t.state)).length;
  const coverage: ScoreCoverage = {
    applicable: applicable.length,
    tested,
    passed: count("pass"),
    warnings: count("warn"),
    failed: count("fail"),
    inconclusive: count("inconclusive"),
    notTested: count("not_tested"),
    notApplicable: count("not_applicable"),
    percent: applicable.length ? Math.round((tested / applicable.length) * 100) : 0,
  };

  const score = Math.max(0, Math.min(100, Math.round(tests.reduce((s, t) => s + t.points, 0))));
  return { formulaVersion: ZGI_VERSION, score, categories, tests, coverage, complete: tested === applicable.length && applicable.length > 0 };
}
