import type { CrawlerProbe, Finding, FindingEvidence, GeoScoring, ScoredTest } from "./types";
import { SEVERITY_ORDER, TEST_CATALOG, TestDef } from "./zgiTests";
import { explanationFor } from "./zgiExplanations";
import type { SitemapAnalysis } from "./sitemapAnalysis";
import type { HttpAnalysis } from "./httpAnalysis";
import { crawlFacts, shortUrl, type SiteCrawl } from "./siteCrawl";

export interface FindingContext {
  pageUrl: string;
  /** HTTP status of /robots.txt, when it was fetched. */
  robotsStatus: number | null;
  /** HTTP status of /llms.txt, when it was fetched. */
  llmsStatus: number | null;
  probes: CrawlerProbe[] | null;
  /** Sitemap analysis, when it was run. */
  sitemap?: SitemapAnalysis | null;
  /** HTTP analysis, when it was run. */
  http?: HttpAnalysis | null;
  /** Multi-page crawl, when it was run. */
  crawl?: SiteCrawl | null;
  now?: () => Date;
}

const originOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};
const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function fill(text: string, ctx: FindingContext): string {
  return text.replaceAll("{origin}", originOf(ctx.pageUrl)).replaceAll("{url}", ctx.pageUrl).replaceAll("{host}", hostOf(ctx.pageUrl));
}

function evidenceFor(def: TestDef, t: ScoredTest, ctx: FindingContext, timestamp: string): FindingEvidence[] {
  const origin = originOf(ctx.pageUrl);

  if (def.token) {
    const list: FindingEvidence[] = [
      {
        test: `robots.txt evaluation for ${def.token}`,
        requestedUrl: `${origin}/robots.txt`,
        httpResponse: ctx.robotsStatus === null ? null : `HTTP ${ctx.robotsStatus}`,
        matchedRule: t.evidence,
        result: t.state,
        timestamp,
      },
    ];
    const p = ctx.probes?.find((x) => x.token === def.token);
    if (p && p.userAgent) {
      list.push({
        test: `${def.token} access simulation`,
        requestedUrl: p.requestedUrl,
        httpResponse: p.httpStatus === null ? "no response" : `HTTP ${p.httpStatus} (browser control: ${p.controlStatus === null ? "no response" : `HTTP ${p.controlStatus}`})`,
        matchedRule: null,
        result: `${p.status}: ${p.evidence}`,
        timestamp: p.testedAt,
      });
    }
    return list;
  }

  if (def.id === "GEO-120-SIMULATED-ACCESS") {
    const scored = new Set(TEST_CATALOG.filter((x) => x.token && x.weight > 0).map((x) => x.token));
    const rows = (ctx.probes ?? []).filter((p) => scored.has(p.token) && p.robots.state !== "blocked");
    if (rows.length === 0) return [{ test: def.name, requestedUrl: ctx.pageUrl, httpResponse: null, matchedRule: null, result: t.evidence, timestamp }];
    return rows.map((p) => ({
      test: `${p.name} access simulation`,
      requestedUrl: p.requestedUrl,
      httpResponse: p.httpStatus === null ? "no response" : `HTTP ${p.httpStatus} (browser control: ${p.controlStatus === null ? "no response" : `HTTP ${p.controlStatus}`})`,
      matchedRule: null,
      result: p.status,
      timestamp: p.testedAt,
    }));
  }

  if (def.id === "GEO-204-SITEMAP-URLS" && ctx.sitemap && ctx.sitemap.sample.length > 0) {
    const bad = ctx.sitemap.sample.filter((x) => x.status !== "ok");
    const rows = bad.length > 0 ? bad : ctx.sitemap.sample;
    return rows.map((x) => ({
      test: `Sitemap URL request (${x.status})`,
      requestedUrl: x.url,
      httpResponse: x.httpStatus === null ? "no response" : `HTTP ${x.httpStatus}${x.location ? ` -> ${x.location}` : ""}`,
      matchedRule: null,
      result: x.status,
      timestamp: x.testedAt,
    }));
  }
  if ((def.id === "GEO-203-SITEMAP-VALID" || def.id === "GEO-205-SITEMAP-LASTMOD") && ctx.sitemap) {
    return [{ test: def.name, requestedUrl: ctx.sitemap.sitemapUrl, httpResponse: `HTTP ${ctx.sitemap.httpStatus}`, matchedRule: null, result: t.evidence, timestamp: ctx.sitemap.testedAt }];
  }

  if (def.id.startsWith("GEO-80") && ctx.crawl && def.id !== "GEO-805-ORPHAN-PAGES" && def.id !== "GEO-806-SITEMAP-INDEXABLE") {
    const f = crawlFacts(ctx.crawl);
    const at = ctx.crawl.testedAt;
    const row = (test: string, url: string, resp: string, result: string): FindingEvidence => ({ test, requestedUrl: url, httpResponse: resp, matchedRule: null, result, timestamp: at });
    let rows: FindingEvidence[] = [];
    if (def.id === "GEO-801-INTERNAL-LINKS") rows = f.broken.map((p) => row("Internal link target", p.url, `HTTP ${p.status}`, `linked from ${p.linkedFrom ?? "the start page"}`));
    if (def.id === "GEO-802-INTERNAL-REDIRECTS") rows = f.redirecting.map((p) => row("Internal link target", p.url, `HTTP ${p.status} -> ${shortUrl(p.location ?? "", 140)}`, `linked from ${p.linkedFrom ?? "the start page"}`));
    if (def.id === "GEO-803-CANONICAL-CONSISTENCY") rows = [...f.canonical.otherSite, ...f.canonical.otherPage].map((p) => row("Canonical link", p.url, `HTTP ${p.status}`, `canonical: ${p.canonical}`));
    if (def.id === "GEO-804-DUPLICATE-URLS") rows = f.duplicates.map((g) => row("URL variants of one page", g.urls[0], "", g.urls.join(" | ")));
    if (rows.length > 0) return rows.slice(0, 10);
  }

  if (def.id >= "GEO-502" && def.id < "GEO-509" && ctx.http) {
    const h = ctx.http;
    if (def.id === "GEO-504-REDIRECT-CHAIN" && h.chain.length > 0) {
      return h.chain.map((x) => ({
        test: "Redirect hop",
        requestedUrl: x.url,
        httpResponse: `HTTP ${x.status}${x.location ? ` -> ${x.location}` : ""} (${x.ms} ms)`,
        matchedRule: null,
        result: t.state,
        timestamp: h.testedAt,
      }));
    }
    if (def.id === "GEO-503-HTTPS-REDIRECT" && h.httpProbe) {
      return [{ test: def.name, requestedUrl: `http://${(() => { try { return new URL(h.finalUrl ?? h.startUrl).host; } catch { return ""; } })()}/`, httpResponse: h.httpProbe.firstStatus === null ? "no response" : `HTTP ${h.httpProbe.firstStatus}${h.httpProbe.firstLocation ? ` -> ${h.httpProbe.firstLocation}` : ""}`, matchedRule: null, result: t.evidence, timestamp: h.testedAt }];
    }
    return [{ test: def.name, requestedUrl: h.finalUrl ?? h.startUrl, httpResponse: h.finalStatus === null ? null : `HTTP ${h.finalStatus}`, matchedRule: null, result: t.evidence, timestamp: h.testedAt }];
  }

  const url = def.id === "GEO-201-LLMS-TXT" ? `${origin}/llms.txt` : def.id === "GEO-202-SITEMAP-DIRECTIVE" ? `${origin}/robots.txt` : ctx.pageUrl;
  const status = def.id === "GEO-201-LLMS-TXT" ? ctx.llmsStatus : def.id === "GEO-202-SITEMAP-DIRECTIVE" ? ctx.robotsStatus : null;
  return [{ test: def.name, requestedUrl: url, httpResponse: status === null ? null : `HTTP ${status}`, matchedRule: null, result: t.evidence, timestamp }];
}

const affectedUrlFor = (def: TestDef, ctx: FindingContext): string => {
  const origin = originOf(ctx.pageUrl);
  if (def.token || def.id === "GEO-202-SITEMAP-DIRECTIVE") return `${origin}/robots.txt`;
  if (def.id === "GEO-201-LLMS-TXT") return `${origin}/llms.txt`;
  if (ctx.crawl && def.id.startsWith("GEO-80")) {
    const f = crawlFacts(ctx.crawl);
    const first =
      def.id === "GEO-801-INTERNAL-LINKS" ? f.broken[0]?.url
      : def.id === "GEO-802-INTERNAL-REDIRECTS" ? f.redirecting[0]?.url
      : def.id === "GEO-803-CANONICAL-CONSISTENCY" ? (f.canonical.otherSite[0] ?? f.canonical.otherPage[0])?.url
      : def.id === "GEO-804-DUPLICATE-URLS" ? f.duplicates[0]?.urls[0]
      : def.id === "GEO-806-SITEMAP-INDEXABLE" ? f.noindexPages[0]?.url
      : undefined;
    if (first) return first;
  }
  if (def.id >= "GEO-502" && def.id < "GEO-509") return ctx.http?.finalUrl ?? ctx.http?.startUrl ?? ctx.pageUrl;
  if (def.id.startsWith("GEO-203") || def.id.startsWith("GEO-204") || def.id.startsWith("GEO-205")) return ctx.sitemap?.sitemapUrl ?? `${origin}/sitemap.xml`;
  return ctx.pageUrl;
};

/**
 * One finding for every test that did not pass cleanly (fail, warn, inconclusive, not tested).
 * Passed and not-applicable tests produce none. Ordered by predefined severity, then points lost.
 */
export function buildFindings(scoring: GeoScoring, ctx: FindingContext): Finding[] {
  const timestamp = (ctx.now ?? (() => new Date()))().toISOString();
  const rank = (s: string) => SEVERITY_ORDER.indexOf(s as (typeof SEVERITY_ORDER)[number]);

  return scoring.tests
    .filter((t) => t.state !== "pass" && t.state !== "not_applicable")
    .map((t): Finding => {
      const def = TEST_CATALOG.find((d) => d.id === t.id)!;
      const ex = explanationFor(def);
      return {
        id: t.id,
        title: ex.title[t.state] ?? `${def.name}: ${t.state.replace("_", " ")}`,
        category: t.category,
        severity: t.severity,
        affectedUrl: affectedUrlFor(def, ctx),
        testResult: t.state,
        expected: def.expected,
        observed: t.evidence,
        evidence: evidenceFor(def, t, ctx, timestamp),
        explanation: {
          whatWasTested: fill(ex.whatWasTested, ctx),
          whyItMatters: fill(ex.whyItMatters, ctx),
          whatTheResultMeans: fill(ex.meaning[t.state] ?? "", ctx),
          whatToVerify: fill(ex.whatToVerify, ctx),
        },
        geoImplications: fill(ex.geoImplications, ctx),
        verificationMethod: fill(ex.verificationMethod, ctx),
        pointsLost: Math.round((t.maxPoints - t.points) * 10) / 10,
        limitations: ex.limitations,
      };
    })
    .sort((a, b) => rank(a.severity) - rank(b.severity) || b.pointsLost - a.pointsLost || a.id.localeCompare(b.id));
}
