import { checkPublicUrl } from "./urlSafety";
import { hasNoindex, parseHtmlFacts } from "./htmlFacts";
import { readableText } from "./pageWeight";
import { timeoutSignal } from "./fetchTimeout";

/**
 * Bounded multi-page crawl (roadmap Stage 3). Starting from the page already analysed, it follows
 * same-site links breadth-first, fetches each page without running scripts, and records plain
 * facts: HTTP status, redirect target, canonical, noindex, and which pages link where.
 *
 * Deterministic: the same site state gives the same crawl order and the same results.
 *
 * Limits, stated honestly:
 *  - At most MAX_FETCH pages and TIME_BUDGET_MS of wall time. When either stops the crawl, the
 *    result says `truncated`, and tests that need the whole site report "could not be determined".
 *  - Pages are fetched without a browser, so links that scripts add are not seen.
 *  - Redirecting links are recorded, not followed.
 *  - robots.txt Disallow rules are not applied (this is a user-requested audit of one site).
 */

export const MAX_FETCH = 24;
/** Highest page count a caller may ask for (the start page counts as one of them). */
export const MAX_PAGES_CAP = 50;
/** "Pages to check" as the user sees it (the start page included) turned into the number of pages to fetch. */
export function clampCrawlPages(pages: unknown, cap = MAX_PAGES_CAP): number {
  const n = typeof pages === "string" ? Number(pages) : typeof pages === "number" ? pages : NaN;
  if (!Number.isFinite(n)) return MAX_FETCH;
  return Math.max(0, Math.min(Math.floor(n), cap) - 1);
}
export const TIME_BUDGET_MS = 12_000;
const PAGE_TIMEOUT_MS = 5_000;
const CONCURRENCY = 5;
const MAX_BODY_CHARS = 1_000_000;
const MAX_DISCOVERED = 5_000;
const UA = "Mozilla/5.0 (compatible; ZyntloxAudit/2.5; +https://zyntlox.com)";
const SKIP_EXT = /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|css|js|mjs|json|xml|txt|zip|gz|mp4|mp3|webm|woff2?|ttf|eot|docx?|xlsx?|pptx?)$/i;

/**
 * Paths that are session or account flows, not content pages: fetching them proves nothing about the
 * site's content (and a logout link must never be requested). They are left out of the crawl.
 */
const SKIP_PATH = /(^|\/)(log-?out|sign-?out|log-?in|sign-?in|register|cart|checkout|account|customer_authentication|wp-login\.php|wp-admin|cdn-cgi)(\/|$|\.)/i;

export type PageType = "home" | "blog" | "product" | "collection" | "docs" | "about" | "contact" | "pricing" | "legal" | "service" | "other";

/**
 * Page type from the URL path alone (first path segment, a two-letter language prefix such as /en/ skipped).
 * A heuristic: a page whose URL gives no hint is "other", and it never looks at the page content.
 */
export function classifyPageType(url: string): PageType {
  let segs: string[];
  try {
    segs = new URL(url).pathname.toLowerCase().split("/").filter(Boolean);
  } catch {
    return "other";
  }
  if (segs.length > 1 && /^[a-z]{2}(-[a-z]{2})?$/.test(segs[0])) segs = segs.slice(1);
  // A path that is only a common language code ("/en/") is that language's home page.
  else if (segs.length === 1 && /^(en|de|fr|es|it|pt|nl|sv|da|no|fi|pl|tr|ru|ar|ja|ko|zh|hi|ur|id|vi|th|cs|el|he|hu|ro|uk|bg)(-[a-z]{2})?$/.test(segs[0])) segs = [];
  if (segs.length === 0 || /^(index|home|default)(\.[a-z]+)?$/.test(segs[0])) return "home";
  const s = segs[0].replace(/\.[a-z]+$/, "");
  if (/^\d{4}$/.test(s) && /^\d{2}$/.test(segs[1] ?? "")) return "blog";
  if (/^(blogs?|news|articles?|posts?|insights|journal|stories|press)$/.test(s)) return "blog";
  if (/^(products?|shop|items?|p)$/.test(s)) return "product";
  if (/^(collections?|categor(y|ies)|catalog|c)$/.test(s)) return "collection";
  if (/^(docs?|documentation|help|support|faqs?|kb|guides?|learn)$/.test(s) || s.startsWith("help-")) return "docs";
  if (/^(about|about-us|company|team|our-story|who-we-are)$/.test(s)) return "about";
  if (/^(contact|contact-us|get-in-touch)$/.test(s)) return "contact";
  if (/^(pricing|plans|price)$/.test(s)) return "pricing";
  if (/^(privacy|privacy-policy|terms|terms-of-service|terms-and-conditions|legal|cookies?|disclaimer|refund-policy|shipping-policy)$/.test(s)) return "legal";
  if (/^(services?|solutions?|industries|capabilities|what-we-do)$/.test(s)) return "service";
  return "other";
}

export interface CrawledPage {
  url: string;
  pageType: PageType;
  /** HTTP status; 0 = no response (blocked, network error or timeout). */
  status: number;
  /** Redirect target for 3xx, resolved to an absolute URL. */
  location: string | null;
  isHtml: boolean;
  canonical: string | null;
  noindex: boolean;
  title: string | null;
  readableChars: number;
  /** First page that linked here (the start page for the start URL itself). */
  linkedFrom: string | null;
  referrers: number;
}

export interface SiteCrawl {
  startUrl: string;
  pages: CrawledPage[];
  fetched: number;
  limit: number;
  /** True when pages were left unfetched because of the page limit or the time budget. */
  truncated: boolean;
  /** Distinct internal URLs seen in links (including those not fetched). */
  discovered: number;
  /** Variant keys (see variantKey) of every internal URL seen. */
  discoveredKeys: string[];
  /** Raw internal URLs seen, capped. */
  discoveredUrls: string[];
  testedAt: string;
  /** URLs left unfetched because the caller's skipUrl rule (robots.txt) disallowed them. */
  skippedByRobots?: number;
}

/** What the crawl needs to know about the page it starts from (so the page HTML need not be kept). */
export interface CrawlSeed {
  url: string;
  links: string[];
  canonical: string | null;
  noindex: boolean;
  title: string | null;
  readableChars: number;
}

export function makeCrawlSeed(html: string, url: string): CrawlSeed {
  const facts = parseHtmlFacts(html);
  let canonical: string | null = null;
  try {
    canonical = facts.canonicalHref ? new URL(facts.canonicalHref, url).href : null;
  } catch {}
  return { url, links: extractInternalLinks(html, url), canonical, noindex: hasNoindex(facts.robotsMeta), title: facts.title, readableChars: readableText(html).length };
}

export interface CrawlDeps {
  fetchImpl?: typeof fetch;
  allowUrl?: (url: string) => Promise<boolean>;
  /** Return true to leave a URL unfetched (for example, robots.txt disallows it). Counted in `skippedByRobots`. */
  skipUrl?: (url: string) => boolean;
  now?: () => Date;
  timeBudgetMs?: number;
  maxFetch?: number;
  /** Parallel requests (default 5). */
  concurrency?: number;
  /** Pause after each request of a worker, in ms (default 0). Lets a caller crawl politely. */
  delayMs?: number;
  /** Called with every fetched HTML page (status 200) so a caller can analyse it without the crawl keeping the HTML. */
  /** Retries when a page answers 429 or 503, with exponential backoff (honouring Retry-After). Default 0: the website does not retry. */
  retries?: number;
  /** First backoff in ms (doubles each retry; default 1000). */
  backoffBaseMs?: number;
  /** Most distinct URLs to remember (default 5000). */
  maxDiscovered?: number;
  onPage?: (page: { url: string; html: string; headers: Headers }) => void | Promise<void>;
}

// ---------------------------------------------------------------- pure helpers

export const siteHost = (u: string): string | null => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};

const TRACKING = /^(utm_|fbclid$|gclid$|msclkid$|mc_cid$|mc_eid$|ref$|ref_src$|_ga$)/i;

/**
 * Two URLs with the same key show the same page under different spellings: with or without www,
 * trailing slash, index.html, tracking parameters, or http versus https.
 */
export function variantKey(u: string): string {
  try {
    const x = new URL(u);
    let path = x.pathname.replace(/\/(index|default)\.(html?|php|aspx?)$/i, "/").replace(/\/+$/, "");
    if (path === "") path = "/";
    const params = [...x.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b));
    const q = params.length ? "?" + params.map(([k, v]) => `${k}=${v}`).join("&") : "";
    return `${x.hostname.toLowerCase().replace(/^www\./, "")}${path}${q}`;
  } catch {
    return u;
  }
}

/** Internal, crawlable page URLs found in the anchors of a page, fragment removed, in document order. */
export function extractInternalLinks(html: string, pageUrl: string): string[] {
  const host = siteHost(pageUrl);
  const doc = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of doc.matchAll(/<a\b([^>]*)>/gi)) {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[1]);
    const h = (href?.[1] ?? href?.[2] ?? "").trim();
    if (!h || h.startsWith("#") || /^(javascript|mailto|tel|data):/i.test(h)) continue;
    let abs: URL;
    try {
      abs = new URL(h.replace(/&amp;/g, "&"), pageUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(abs.protocol) || siteHost(abs.href) !== host) continue;
    if (SKIP_EXT.test(abs.pathname) || SKIP_PATH.test(abs.pathname)) continue;
    abs.hash = "";
    const s = abs.href;
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

export interface DuplicateGroup {
  key: string;
  urls: string[];
}

/** Groups of different URL spellings that point at one page. Only groups with two or more spellings. */
export function duplicateGroups(urls: string[]): DuplicateGroup[] {
  // "https://a.test" and "https://a.test/" are the same URL (the root path is always "/"), so spellings are
  // first put in the standard form a URL parser produces; only real differences are reported.
  const standard = (u: string): string => {
    try {
      const x = new URL(u);
      x.hash = "";
      return x.href;
    } catch {
      return u;
    }
  };
  const by = new Map<string, Set<string>>();
  for (const raw of urls) {
    const u = standard(raw);
    const k = variantKey(u);
    if (!by.has(k)) by.set(k, new Set());
    by.get(k)!.add(u);
  }
  return [...by.entries()].filter(([, s]) => s.size > 1).map(([key, s]) => ({ key, urls: [...s].sort() })).sort((a, b) => a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------- crawl

/**
 * Never throws. `seed` describes the page already analysed (its links start the crawl); that page
 * is not fetched again.
 */
export async function crawlSite(seed: CrawlSeed, deps: CrawlDeps = {}): Promise<SiteCrawl> {
  const startUrl = seed.url;
  const doFetch = deps.fetchImpl ?? fetch;
  const now = deps.now ?? (() => new Date());
  const budget = deps.timeBudgetMs ?? TIME_BUDGET_MS;
  const maxFetch = deps.maxFetch ?? MAX_FETCH;
  const started = Date.now();
  const hostCache = new Map<string, Promise<boolean>>();
  const allow = (u: string): Promise<boolean> => {
    const h = siteHost(u) ?? u;
    if (!hostCache.has(h)) hostCache.set(h, deps.allowUrl ? deps.allowUrl(u) : checkPublicUrl(u).then((r) => r.ok));
    return hostCache.get(h)!;
  };

  const resolveCanonical = (href: string | null, base: string): string | null => {
    if (!href) return null;
    try {
      return new URL(href, base).href;
    } catch {
      return null;
    }
  };
  const startPage: CrawledPage = {
    url: startUrl, pageType: classifyPageType(startUrl), status: 200, location: null, isHtml: true, canonical: seed.canonical,
    noindex: seed.noindex, title: seed.title, readableChars: seed.readableChars, linkedFrom: null, referrers: 0,
  };

  const pages: CrawledPage[] = [startPage];
  const referrers = new Map<string, { first: string; count: number }>();
  const known = new Set<string>([startUrl]); // raw URLs queued or fetched
  const queue: string[] = [];
  const discovered: string[] = [startUrl];
  // Links to a different spelling of the site's host (www or not, http or https) are the ones that reveal
  // redirects, and the same-page dedupe would otherwise leave them behind the 24-page limit; a few of each go first.
  const startSpelling = (() => {
    try {
      const x = new URL(startUrl);
      return `${x.protocol}//${x.hostname.toLowerCase()}`;
    } catch {
      return "";
    }
  })();
  const spellingSeen = new Map<string, number>();
  const spellingOf = (u: string): string => {
    try {
      const x = new URL(u);
      return `${x.protocol}//${x.hostname.toLowerCase()}`;
    } catch {
      return "";
    }
  };
  const addLinks = (links: string[], from: string) => {
    for (const l of links) {
      const r = referrers.get(l);
      if (r) r.count++;
      else referrers.set(l, { first: from, count: 1 });
      if (!known.has(l) && discovered.length < (deps.maxDiscovered ?? MAX_DISCOVERED)) {
        known.add(l);
        discovered.push(l);
        const sp = spellingOf(l);
        if (sp && sp !== startSpelling && (spellingSeen.get(sp) ?? 0) < 3) {
          spellingSeen.set(sp, (spellingSeen.get(sp) ?? 0) + 1);
          queue.unshift(l);
        } else queue.push(l);
      }
    }
  };
  addLinks(seed.links, startUrl);

  const fetchOne = async (url: string): Promise<{ page: CrawledPage; links: string[] }> => {
    const ref = referrers.get(url);
    const base: CrawledPage = { url, pageType: classifyPageType(url), status: 0, location: null, isHtml: false, canonical: null, noindex: false, title: null, readableChars: 0, linkedFrom: ref?.first ?? null, referrers: ref?.count ?? 0 };
    try {
      if (!(await allow(url))) return { page: base, links: [] };
      let res = await doFetch(url, {
        redirect: "manual",
        headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,*/*" },
        signal: timeoutSignal(PAGE_TIMEOUT_MS),
      });
      // Too Many Requests / Service Unavailable: wait and try again instead of recording a false failure.
      for (let attempt = 0; attempt < (deps.retries ?? 0) && (res.status === 429 || res.status === 503); attempt++) {
        const ra = Number(res.headers.get("retry-after"));
        const wait = Math.min(Number.isFinite(ra) && ra > 0 ? ra * 1000 : (deps.backoffBaseMs ?? 1000) * 2 ** attempt, 30_000);
        await res.body?.cancel().catch(() => {});
        await new Promise((r) => setTimeout(r, wait));
        res = await doFetch(url, {
          redirect: "manual",
          headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,*/*" },
          signal: timeoutSignal(PAGE_TIMEOUT_MS),
        });
      }
      base.status = res.status;
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel().catch(() => {});
        try {
          base.location = new URL(loc, url).href;
        } catch {}
        return { page: base, links: base.location && siteHost(base.location) === siteHost(url) ? [base.location] : [] };
      }
      const type = (res.headers.get("content-type") ?? "").toLowerCase();
      base.isHtml = type.includes("html");
      if (res.status !== 200 || !base.isHtml) {
        await res.body?.cancel().catch(() => {});
        return { page: base, links: [] };
      }
      const html = (await res.text()).slice(0, MAX_BODY_CHARS);
      const facts = parseHtmlFacts(html);
      base.canonical = resolveCanonical(facts.canonicalHref, url);
      base.noindex = hasNoindex(facts.robotsMeta) || /(^|[\s,])(noindex|none)\b/i.test(res.headers.get("x-robots-tag") ?? "");
      base.title = facts.title;
      base.readableChars = readableText(html).length;
      if (deps.onPage) await Promise.resolve(deps.onPage({ url, html, headers: res.headers })).catch(() => {});
      return { page: base, links: extractInternalLinks(html, url) };
    } catch {
      return { page: base, links: [] };
    }
  };

  let fetchedCount = 0;
  let skipped = 0;
  const worker = async () => {
    while (queue.length > 0 && fetchedCount < maxFetch && Date.now() - started < budget) {
      const url = queue.shift()!;
      if (deps.skipUrl?.(url)) {
        skipped++;
        continue;
      }
      fetchedCount++;
      const { page, links } = await fetchOne(url);
      pages.push(page);
      addLinks(links, url);
      if (deps.delayMs) await new Promise((r) => setTimeout(r, deps.delayMs));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, deps.concurrency ?? CONCURRENCY) }, worker));

  // Referrer counts for pages fetched early may have grown after they were recorded.
  for (const p of pages) {
    const r = referrers.get(p.url);
    if (r) p.referrers = r.count;
  }

  return {
    startUrl,
    pages,
    fetched: fetchedCount,
    limit: maxFetch,
    truncated: queue.length > 0,
    discovered: discovered.length,
    discoveredKeys: [...new Set(discovered.map(variantKey))],
    discoveredUrls: discovered,
    testedAt: now().toISOString(),
    ...(deps.skipUrl ? { skippedByRobots: skipped } : {}),
  };
}

// ---------------------------------------------------------------- derived facts (pure)

export interface CrawlFacts {
  broken: CrawledPage[];
  redirecting: CrawledPage[];
  unclear: number;
  checked: number;
  canonical: { pages: number; missing: number; self: number; otherPage: CrawledPage[]; otherSite: CrawledPage[] };
  noindexPages: CrawledPage[];
  duplicates: DuplicateGroup[];
  /** True when some fetched page has almost no text without scripts, so its links may be missing. */
  scriptDependent: boolean;
}

const norm = (u: string): string => variantKey(u);

export function crawlFacts(c: SiteCrawl): CrawlFacts {
  const others = c.pages.filter((p) => p.url !== c.startUrl);
  const htmlPages = c.pages.filter((p) => p.status === 200 && p.isHtml);
  const withCanon = htmlPages.filter((p) => p.canonical);
  return {
    broken: others.filter((p) => p.status === 404 || p.status === 410),
    redirecting: others.filter((p) => p.status >= 300 && p.status < 400 && p.location),
    unclear: others.filter((p) => p.status === 0 || p.status === 403 || p.status === 429 || p.status >= 500).length,
    checked: others.length,
    canonical: {
      pages: htmlPages.length,
      missing: htmlPages.length - withCanon.length,
      self: withCanon.filter((p) => norm(p.canonical!) === norm(p.url)).length,
      otherPage: withCanon.filter((p) => siteHost(p.canonical!) === siteHost(p.url) && norm(p.canonical!) !== norm(p.url)),
      otherSite: withCanon.filter((p) => siteHost(p.canonical!) !== siteHost(p.url)),
    },
    noindexPages: htmlPages.filter((p) => p.noindex),
    duplicates: duplicateGroups(c.discoveredUrls),
    scriptDependent: htmlPages.some((p) => p.readableChars < 100),
  };
}

// ---------------------------------------------------------------- query-parameter URLs (pure)

export interface QueryUrlFacts {
  total: number;
  withParams: string[];
  /** Parameter names with the number of internal URLs that carry them, most common first. */
  params: { name: string; count: number }[];
  /** Fetched pages whose URL carries parameters, and where their canonical points. */
  fetched: number;
  canonicalClean: number;
  canonicalSelf: number;
  canonicalOther: number;
  canonicalMissing: number;
}

/** Internal URLs that carry real query parameters (tracking parameters are ignored, as in variantKey). */
export function queryUrlFacts(c: SiteCrawl): QueryUrlFacts {
  const hasQuery = (u: string): boolean => {
    try {
      return [...new URL(u).searchParams.keys()].some((k) => !TRACKING.test(k));
    } catch {
      return false;
    }
  };
  const all = [...new Set(c.discoveredUrls.map((u) => { try { const x = new URL(u); x.hash = ""; return x.href; } catch { return u; } }))];
  const withParams = all.filter(hasQuery);
  const names = new Map<string, number>();
  for (const u of withParams) for (const k of new Set([...new URL(u).searchParams.keys()].filter((k) => !TRACKING.test(k)))) names.set(k, (names.get(k) ?? 0) + 1);
  const fetched = c.pages.filter((p) => p.status === 200 && p.isHtml && hasQuery(p.url));
  let canonicalClean = 0, canonicalSelf = 0, canonicalOther = 0, canonicalMissing = 0;
  for (const p of fetched) {
    if (!p.canonical) canonicalMissing++;
    else if (!hasQuery(p.canonical)) canonicalClean++;
    else if (variantKey(p.canonical) === variantKey(p.url)) canonicalSelf++;
    else canonicalOther++;
  }
  return {
    total: all.length,
    withParams,
    params: [...names.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    fetched: fetched.length,
    canonicalClean, canonicalSelf, canonicalOther, canonicalMissing,
  };
}

/** A URL shortened for display: very long query strings (tokens, session data) are cut to "?…". */
export function shortUrl(u: string, max = 100): string {
  if (u.length <= max) return u;
  try {
    const x = new URL(u);
    const base = x.origin + x.pathname;
    if (base.length > max) return base.slice(0, max - 1) + "…";
    return base + (x.search ? "?…" : "");
  } catch {
    return u.slice(0, max - 1) + "…";
  }
}

// ---------------------------------------------------------------- report (pure)

export interface UrlFinding {
  url: string;
  pageType: PageType;
  /** HTTP status of the URL as the crawl saw it; 0 = no answer. */
  status: number;
  issue: string;
  testId: string;
  severity: "Informational";
  evidence: string;
  timestamp: string;
}

export interface CrawlReport {
  startUrl: string;
  testedAt: string;
  /** Pages the crawl was allowed to test, the start page included. */
  limitPages: number;
  /** True when pages were left untested because of the page limit or the time budget. */
  truncated: boolean;
  summary: {
    discovered: number;
    tested: number;
    notTested: number;
    ok: number;
    redirected: number;
    notFound: number;
    /** Requests with no usable answer (blocked, refused, server error, timeout); not counted as broken. */
    unclear: number;
    nonHtml: number;
  };
  byType: { type: PageType; discovered: number; tested: number }[];
  /** Every tested page, start page first. */
  pages: { url: string; pageType: PageType; status: number; location: string | null; canonical: string | null; noindex: boolean; title: string | null; issues: string[] }[];
  /** One row per URL and issue. Capped. */
  rows: UrlFinding[];
  rowsCapped: boolean;
}

const MAX_ROWS = 300;
const MAX_PAGES_LISTED = 100;

export function buildCrawlReport(c: SiteCrawl, sitemapLocs: string[] | null = null): CrawlReport {
  const f = crawlFacts(c);
  const at = c.testedAt;
  const typeOf = new Map(c.pages.map((p) => [p.url, p.pageType] as const));
  const rows: UrlFinding[] = [];
  const add = (url: string, status: number, issue: string, testId: string, evidence: string) =>
    rows.push({ url, pageType: typeOf.get(url) ?? classifyPageType(url), status, issue, testId, severity: "Informational", evidence, timestamp: at });
  const from = (p: CrawledPage) => `Linked from ${shortUrl(p.linkedFrom ?? c.startUrl)}.`;

  const inMap = new Set((sitemapLocs ?? []).map(variantKey));
  const issuesOf = new Map<string, string[]>();
  const note = (url: string, issue: string) => issuesOf.set(url, [...(issuesOf.get(url) ?? []), issue]);

  for (const p of c.pages.filter((x) => x.url !== c.startUrl)) {
    if (p.status === 404 || p.status === 410) {
      add(p.url, p.status, "Link leads to a missing page", "GEO-801-INTERNAL-LINKS", `HTTP ${p.status}. ${from(p)}`);
      note(p.url, "missing page");
    } else if (p.status >= 300 && p.status < 400 && p.location) {
      add(p.url, p.status, "Link points at a URL that redirects", "GEO-802-INTERNAL-REDIRECTS", `HTTP ${p.status} -> ${shortUrl(p.location, 140)}. ${from(p)}`);
      note(p.url, "redirects");
    } else if (p.status === 0 || p.status === 403 || p.status === 429 || p.status >= 500) {
      add(p.url, p.status, "No usable answer (not counted as broken)", "GEO-801-INTERNAL-LINKS", `${p.status === 0 ? "No response (blocked, network error or timeout)" : `HTTP ${p.status}`}. ${from(p)}`);
      note(p.url, "no usable answer");
    }
  }
  for (const p of c.pages.filter((x) => x.status === 200 && x.isHtml)) {
    if (p.canonical && siteHost(p.canonical) !== siteHost(p.url)) {
      add(p.url, p.status, "Canonical points at another site", "GEO-803-CANONICAL-CONSISTENCY", `canonical: ${shortUrl(p.canonical, 140)}`);
      note(p.url, "canonical on another site");
    } else if (p.canonical && variantKey(p.canonical) !== variantKey(p.url)) {
      add(p.url, p.status, "Canonical names a different page", "GEO-803-CANONICAL-CONSISTENCY", `canonical: ${shortUrl(p.canonical, 140)}`);
      note(p.url, "different canonical");
    } else if (!p.canonical) {
      add(p.url, p.status, "No canonical link", "GEO-803-CANONICAL-CONSISTENCY", "The page declares no rel=canonical.");
      note(p.url, "no canonical");
    }
    if (!p.title) {
      add(p.url, p.status, "No page title", "GEO-702-TITLE", "The page has no <title> text.");
      note(p.url, "no title");
    }
    if (p.noindex && inMap.has(variantKey(p.url))) {
      add(p.url, p.status, "Listed in the sitemap but marked noindex", "GEO-806-SITEMAP-INDEXABLE", "The page carries a noindex directive and is listed in the sitemap.");
      note(p.url, "noindex in sitemap");
    }
  }
  for (const g of f.duplicates) {
    add(g.urls[0], typeOf.has(g.urls[0]) ? c.pages.find((p) => p.url === g.urls[0])?.status ?? 0 : 0, "Same page linked under several URLs", "GEO-804-DUPLICATE-URLS", g.urls.map((u) => shortUrl(u)).join(" | "));
    note(g.urls[0], "several spellings");
  }

  const tested = c.pages.length;
  const typeCounts = new Map<PageType, { discovered: number; tested: number }>();
  const bump = (t: PageType, k: "discovered" | "tested") => {
    const e = typeCounts.get(t) ?? { discovered: 0, tested: 0 };
    e[k]++;
    typeCounts.set(t, e);
  };
  const distinct = new Set<string>();
  for (const u of c.discoveredUrls) {
    const k = variantKey(u);
    if (!distinct.has(k)) {
      distinct.add(k);
      bump(classifyPageType(u), "discovered");
    }
  }
  for (const p of c.pages) bump(p.pageType, "tested");

  const others = c.pages.filter((p) => p.url !== c.startUrl);
  return {
    startUrl: c.startUrl,
    testedAt: at,
    limitPages: c.limit + 1,
    truncated: c.truncated,
    summary: {
      discovered: c.discovered,
      tested,
      notTested: Math.max(0, c.discovered - tested),
      ok: c.pages.filter((p) => p.status === 200).length,
      redirected: others.filter((p) => p.status >= 300 && p.status < 400).length,
      notFound: others.filter((p) => p.status === 404 || p.status === 410).length,
      unclear: others.filter((p) => p.status === 0 || p.status === 403 || p.status === 429 || p.status >= 500).length,
      nonHtml: c.pages.filter((p) => p.status === 200 && !p.isHtml).length,
    },
    byType: [...typeCounts.entries()].map(([type, v]) => ({ type, ...v })).sort((a, b) => b.discovered - a.discovered || a.type.localeCompare(b.type)),
    pages: c.pages.slice(0, MAX_PAGES_LISTED).map((p) => ({ url: p.url, pageType: p.pageType, status: p.status, location: p.location, canonical: p.canonical, noindex: p.noindex, title: p.title, issues: issuesOf.get(p.url) ?? [] })),
    rows: rows.slice(0, MAX_ROWS),
    rowsCapped: rows.length > MAX_ROWS,
  };
}
