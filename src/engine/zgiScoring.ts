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

export const ZGI_VERSION = "2.7";

/** Statistic figures at which citability credit reaches 1. A documented product choice. */
export const STAT_FULL_AT = 5;

/** Google documents a robots.txt size limit of 500 kibibytes; content beyond it is ignored. */
export const ROBOTS_LIMIT_BYTES = 500 * 1024;

import type { SitemapAnalysis } from "./sitemapAnalysis";
import { formatTokens, PageWeight } from "./pageWeight";
import type { ContentAccess } from "./contentAccess";
import type { PageStructure } from "./pageStructure";
import type { OrgEntity, SchemaAnalysis } from "./schemaAnalysis";
import { hasNoindex, snippetOptOut } from "./htmlFacts";
import { median, type HttpAnalysis } from "./httpAnalysis";
import { crawlFacts, queryUrlFacts, shortUrl, variantKey, type SiteCrawl } from "./siteCrawl";

export interface RobotsObservation {
  state: "allowed" | "blocked" | "inconclusive";
  evidence: string;
}

export interface Observations {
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
      if (s.links.total === 0) return NA("The page has no links.");
      const bad = s.links.genericText + s.links.emptyText;
      const counts = `${s.links.total} links (${s.links.internal} internal, ${s.links.external} external)`;
      return bad === 0 ? pass(`${counts}; none with generic or empty text.`) : fail(`${counts}: ${s.links.genericText} with generic text, ${s.links.emptyText} with no text.`);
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
  const evaluated = TEST_CATALOG.map((def) => ({ def, r: evaluate(def, o) }));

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
