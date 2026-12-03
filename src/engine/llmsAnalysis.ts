/**
 * Two small, unscored measurements around "AI-readable" site files.
 *
 *  1. llms.txt link health: the links written inside /llms.txt are extracted and a sample of the
 *     on-site ones is requested once each (same rules as the sitemap sample: only 404/410 count as
 *     broken; 403/429/5xx and network errors are "unclear").
 *  2. Markdown content negotiation: one request for the page with `Accept: text/markdown`. Cloudflare
 *     documents this as "Markdown for Agents" (Content-Type: text/markdown, Vary includes Accept).
 *     No other provider documents it, so the result is informational.
 *
 * Neither check changes the score. Neither needs a network in tests: fetch and the URL guard are injected.
 */
import { checkPublicUrl } from "./urlSafety";
import { evenSample, mapLimit, probeUrl, type SampleResult } from "./sitemapAnalysis";
import { timeoutSignal } from "./fetchTimeout";

const MAX_LINKS = 200;
const SAMPLE_SIZE = 10;
const SAMPLE_CONCURRENCY = 5;
const MD_TIMEOUT_MS = 6000;
const UA = "Mozilla/5.0 (compatible; ZyntloxAudit/2.2; +https://zyntlox.com)";

export interface LlmsAnalysis {
  /** Distinct http(s) links found in the file (at most MAX_LINKS). */
  linkCount: number;
  onHostCount: number;
  offHostCount: number;
  sample: SampleResult[];
  testedAt: string;
}

export interface MarkdownNegotiation {
  httpStatus: number;
  contentType: string | null;
  /** True when the response's media type is text/markdown. */
  markdown: boolean;
  /** Whether Vary lists Accept; null when the response was not markdown (not judged). */
  varyAccept: boolean | null;
  testedAt: string;
}

export interface ApiCatalogCheck {
  httpStatus: number;
  contentType: string | null;
  /** True when the media type is application/linkset+json (RFC 9727). */
  linkset: boolean;
  testedAt: string;
}

export interface LlmsDeps {
  fetchImpl?: typeof fetch;
  allowUrl?: (url: string) => Promise<boolean>;
  now?: () => Date;
}

const sameHost = (a: string, b: string) => a.toLowerCase().replace(/^www\./, "") === b.toLowerCase().replace(/^www\./, "");

/** Pure. Distinct absolute http(s) links from Markdown links, <url> forms and bare URLs; relative links resolve against origin. */
export function extractLlmsLinks(text: string, origin: string): string[] {
  const found = new Set<string>();
  const add = (raw: string) => {
    let t = raw.trim().replace(/^<|>$/g, "");
    t = t.split(/\s+/)[0] ?? "";
    if (!t || t.startsWith("#") || /^(mailto|tel|javascript|data):/i.test(t)) return;
    try {
      const u = new URL(t, origin + "/");
      if (u.protocol !== "http:" && u.protocol !== "https:") return;
      u.hash = "";
      found.add(u.href);
    } catch { /* not a URL */ }
  };
  const stripped = text.replace(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, href: string) => { add(href); return " "; });
  for (const m of stripped.matchAll(/https?:\/\/[^\s<>)\]"']+/g)) add(m[0].replace(/[.,;:]+$/, ""));
  return [...found].slice(0, MAX_LINKS);
}

/** Never throws. */
export async function analyzeLlmsLinks(origin: string, rawText: string | null, deps: LlmsDeps = {}): Promise<LlmsAnalysis | null> {
  if (rawText === null) return null;
  const d = {
    fetchImpl: deps.fetchImpl ?? fetch,
    allowUrl: deps.allowUrl ?? (async (u: string) => (await checkPublicUrl(u)).ok),
    now: deps.now ?? (() => new Date()),
  };
  const links = extractLlmsLinks(rawText, origin);
  const host = new URL(origin).hostname;
  const onHost = links.filter((l) => { try { return sameHost(new URL(l).hostname, host); } catch { return false; } });
  const sample = await mapLimit(evenSample(onHost, SAMPLE_SIZE), SAMPLE_CONCURRENCY, (u) => probeUrl(u, d));
  return { linkCount: links.length, onHostCount: onHost.length, offHostCount: links.length - onHost.length, sample, testedAt: d.now().toISOString() };
}

/** Never throws; returns null when the request could not be made at all. */
export async function checkMarkdownNegotiation(pageUrl: string, deps: LlmsDeps = {}): Promise<MarkdownNegotiation | null> {
  const f = deps.fetchImpl ?? fetch;
  const allow = deps.allowUrl ?? (async (u: string) => (await checkPublicUrl(u)).ok);
  const now = deps.now ?? (() => new Date());
  try {
    let current = pageUrl;
    for (let hop = 0; hop <= 5; hop++) {
      if (!(await allow(current))) return null;
      const res = await f(current, { redirect: "manual", headers: { "User-Agent": UA, Accept: "text/markdown" }, signal: timeoutSignal(MD_TIMEOUT_MS) });
      await res.body?.cancel().catch(() => {});
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) { current = new URL(loc, current).href; continue; }
      const contentType = res.headers.get("content-type");
      const markdown = res.status === 200 && /^\s*text\/markdown\b/i.test(contentType ?? "");
      const vary = res.headers.get("vary");
      return {
        httpStatus: res.status,
        contentType,
        markdown,
        varyAccept: markdown ? /(^|,)\s*(accept|\*)\s*(,|$)/i.test(vary ?? "") : null,
        testedAt: now().toISOString(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** One request for /.well-known/api-catalog (RFC 9727). Never throws; null when the request could not be made. */
export async function checkApiCatalog(origin: string, deps: LlmsDeps = {}): Promise<ApiCatalogCheck | null> {
  const f = deps.fetchImpl ?? fetch;
  const allow = deps.allowUrl ?? (async (u: string) => (await checkPublicUrl(u)).ok);
  const now = deps.now ?? (() => new Date());
  try {
    let current = `${origin}/.well-known/api-catalog`;
    for (let hop = 0; hop <= 3; hop++) {
      if (!(await allow(current))) return null;
      const res = await f(current, { redirect: "manual", headers: { "User-Agent": UA, Accept: "application/linkset+json" }, signal: timeoutSignal(MD_TIMEOUT_MS) });
      await res.body?.cancel().catch(() => {});
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) { current = new URL(loc, current).href; continue; }
      const contentType = res.headers.get("content-type");
      return { httpStatus: res.status, contentType, linkset: res.status === 200 && /^\s*application\/linkset\+json\b/i.test(contentType ?? ""), testedAt: now().toISOString() };
    }
    return null;
  } catch {
    return null;
  }
}
