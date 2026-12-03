import { gunzipSync } from "node:zlib";
import { checkPublicUrl } from "./urlSafety";
import { timeoutSignal } from "./fetchTimeout";

/**
 * Sitemap analysis (roadmap Stage 2, module 2). Deterministic: every result is a measured fact
 * about a fetched file or a sampled URL. Nothing here is estimated.
 *
 * Limits, stated honestly:
 *  - XML validity is a structural check (well-formed tags, escaped ampersands, a known root
 *    element). It is not validation against the sitemaps.org XSD.
 *  - URL health is a sample (at most SAMPLE_SIZE URLs, evenly spaced), not every URL.
 *  - Only the first declared sitemap, and at most MAX_CHILD_SITEMAPS children of an index, are read.
 */

const FETCH_TIMEOUT_MS = 8000;
const URL_TIMEOUT_MS = 6000;
const MAX_CHARS = 10_000_000;
const MAX_URLS_PER_FILE = 50_000; // sitemaps.org protocol limit
const SAMPLE_SIZE = 10;
const MAX_LOCS = 2000;
const MAX_CHILD_SITEMAPS = 3;
const SAMPLE_CONCURRENCY = 5;
const UA = "Mozilla/5.0 (compatible; ZyntloxAudit/2.2; +https://zyntlox.com)";

export type SampleStatus = "ok" | "redirected" | "broken" | "unclear";

export interface SampleResult {
  url: string;
  status: SampleStatus;
  httpStatus: number | null;
  /** Redirect target for "redirected". */
  location: string | null;
  testedAt: string;
}

export interface SitemapAnalysis {
  /** "robots": a Sitemap: line in robots.txt. "default": /sitemap.xml was tried because none was declared. */
  source: "robots" | "default";
  sitemapUrl: string;
  /** HTTP status of the sitemap file; 0 = blocked, network error or timeout. */
  httpStatus: number;
  kind: "urlset" | "index" | "unknown" | null;
  /** null = could not be judged (no body, or the file was too large to read). */
  xmlValid: boolean | null;
  xmlErrors: string[];
  truncated: boolean;
  urlCount: number;
  childSitemaps: number;
  childrenRead: number;
  childrenFailed: number;
  limitExceeded: boolean;
  lastmodTotal: number;
  lastmodInvalid: number;
  /** lastmod values later than one day from the time of the test (valid values only). */
  lastmodFuture?: number;
  /** Number of distinct valid lastmod dates (calendar day), to spot one date copied onto every URL. */
  lastmodDistinctDays?: number;
  /** lastmod values that are valid W3C Datetime. */
  lastmodValid?: number;
  /** Sitemap URLs on a different host than the site; not sampled. */
  offHostUrls: number;
  /** On-site URLs listed in the sitemap (at most MAX_LOCS), used by the crawl cross-checks. */
  locs?: string[];
  sample: SampleResult[];
  testedAt: string;
}

export interface SitemapDeps {
  fetchImpl?: typeof fetch;
  allowUrl?: (url: string) => Promise<boolean>;
  now?: () => Date;
}

// ---------------------------------------------------------------- parsing (pure)

/** Structural XML check. Returns the root element name and a list of problems (empty = well-formed). */
export function checkXml(xml: string): { root: string | null; errors: string[] } {
  const errors: string[] = [];
  let s = xml.replace(/^﻿/, "");
  s = s
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "");

  const stack: string[] = [];
  let root: string | null = null;
  let closedRoot = false;
  const tag = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)(\/?)>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const textBetween = (from: number, to: number) => {
    const text = s.slice(from, to);
    if (/<|>/.test(text)) errors.push("Stray '<' or '>' in the document");
    if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(text)) errors.push("Unescaped '&' in text (use &amp;)");
    if (closedRoot && text.trim()) errors.push("Content after the root element");
  };
  while ((m = tag.exec(s)) !== null) {
    textBetween(last, m.index);
    last = m.index + m[0].length;
    const [, closing, name, attrs, selfClose] = m;
    if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(attrs)) errors.push("Unescaped '&' in an attribute");
    if (closing) {
      const open = stack.pop();
      if (open !== name) {
        errors.push(`Closing </${name}> does not match <${open ?? "nothing"}>`);
        break;
      }
      if (stack.length === 0) closedRoot = true;
    } else {
      if (closedRoot) {
        errors.push("More than one root element");
        break;
      }
      if (root === null) root = name;
      if (!selfClose) stack.push(name);
      else if (stack.length === 0) closedRoot = true;
    }
    if (errors.length >= 3) break;
  }
  if (errors.length === 0) textBetween(last, s.length);
  if (root === null) errors.push("No XML elements found");
  else if (stack.length > 0 && errors.length === 0) errors.push(`Unclosed element <${stack[stack.length - 1]}> (the file may be cut off)`);
  return { root, errors: errors.slice(0, 3) };
}

const unescapeXml = (v: string) =>
  v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").trim();

const tagValue = (block: string, name: string): string | null => {
  const m = new RegExp(`<(?:[\\w.-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}\\s*>`, "i").exec(block);
  return m ? unescapeXml(m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1")) : null;
};

export interface ParsedSitemap {
  kind: "urlset" | "index" | "unknown";
  urls: { loc: string; lastmod: string | null }[];
  children: string[];
  xmlErrors: string[];
}

export function parseSitemapXml(xml: string): ParsedSitemap {
  const { root, errors } = checkXml(xml);
  const rootLocal = root ? root.split(":").pop()!.toLowerCase() : null;
  const kind = rootLocal === "urlset" ? "urlset" : rootLocal === "sitemapindex" ? "index" : "unknown";
  const urls: ParsedSitemap["urls"] = [];
  const children: string[] = [];
  if (kind === "urlset") {
    for (const m of xml.matchAll(/<(?:[\w.-]+:)?url\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?url\s*>/gi)) {
      const loc = tagValue(m[1], "loc");
      if (loc) urls.push({ loc, lastmod: tagValue(m[1], "lastmod") });
    }
  } else if (kind === "index") {
    for (const m of xml.matchAll(/<(?:[\w.-]+:)?sitemap\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?sitemap\s*>/gi)) {
      const loc = tagValue(m[1], "loc");
      if (loc) children.push(loc);
    }
  } else if (errors.length === 0) {
    errors.push(`Root element <${root}> is neither <urlset> nor <sitemapindex>`);
  }
  return { kind, urls, children, xmlErrors: errors };
}

/** W3C Datetime as the sitemap protocol requires: YYYY, YYYY-MM, YYYY-MM-DD or a full timestamp with a zone. */
export function isValidLastmod(v: string): boolean {
  if (!/^\d{4}(-\d{2}(-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?)?)?$/.test(v)) return false;
  const [y, mo, d] = v.split(/[-T]/);
  if (mo !== undefined && (Number(mo) < 1 || Number(mo) > 12)) return false;
  if (d !== undefined && (Number(d) < 1 || Number(d) > 31)) return false;
  return !Number.isNaN(Date.parse(v.length === 4 ? `${v}-01-01` : v.length === 7 ? `${v}-01` : v)) && Number(y) > 1990;
}

/** At most `n` items, evenly spaced, deterministic. */
export function evenSample<T>(items: T[], n: number): T[] {
  if (items.length <= n) return items.slice();
  return Array.from({ length: n }, (_, i) => items[Math.floor((i * items.length) / n)]);
}

// ---------------------------------------------------------------- network

async function fetchText(
  url: string,
  deps: Required<Pick<SitemapDeps, "fetchImpl" | "allowUrl">>
): Promise<{ status: number; text: string | null; truncated: boolean }> {
  try {
    if (!(await deps.allowUrl(url))) return { status: 0, text: null, truncated: false };
    // Redirects are followed by hand so every hop is checked against the public-address rule.
    let current = url;
    for (let hop = 0; hop <= 5; hop++) {
      const res = await deps.fetchImpl(current, {
        redirect: "manual",
        headers: { "User-Agent": UA, Accept: "application/xml,text/xml,*/*" },
        signal: timeoutSignal(FETCH_TIMEOUT_MS),
      });
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel().catch(() => {});
        current = new URL(loc, current).href;
        if (!(await deps.allowUrl(current))) return { status: 0, text: null, truncated: false };
        continue;
      }
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => {});
        return { status: res.status, text: null, truncated: false };
      }
      let buf = Buffer.from(await res.arrayBuffer());
      if (buf[0] === 0x1f && buf[1] === 0x8b) {
        try {
          buf = gunzipSync(buf, { maxOutputLength: MAX_CHARS });
        } catch {
          return { status: 200, text: null, truncated: true };
        }
      }
      const text = buf.toString("utf8");
      return text.length > MAX_CHARS
        ? { status: 200, text: text.slice(0, MAX_CHARS), truncated: true }
        : { status: 200, text, truncated: false };
    }
    return { status: 0, text: null, truncated: false };
  } catch {
    return { status: 0, text: null, truncated: false };
  }
}

export async function probeUrl(
  url: string,
  deps: Required<Pick<SitemapDeps, "fetchImpl" | "allowUrl" | "now">>
): Promise<SampleResult> {
  const testedAt = deps.now().toISOString();
  const base = { url, testedAt, location: null as string | null };
  try {
    if (!(await deps.allowUrl(url))) return { ...base, status: "unclear", httpStatus: null };
    const res = await deps.fetchImpl(url, {
      redirect: "manual",
      headers: { "User-Agent": UA, Accept: "text/html,*/*" },
      signal: timeoutSignal(URL_TIMEOUT_MS),
    });
    await res.body?.cancel().catch(() => {});
    const s = res.status;
    if (s >= 200 && s < 300) return { ...base, status: "ok", httpStatus: s };
    if (s >= 300 && s < 400) return { ...base, status: "redirected", httpStatus: s, location: res.headers.get("location") };
    // Only 404/410 are proof the URL is gone. Other refusals (403, 429, 5xx) may be our request
    // being blocked or the server being busy, so they are "unclear", never "broken".
    if (s === 404 || s === 410) return { ...base, status: "broken", httpStatus: s };
    return { ...base, status: "unclear", httpStatus: s };
  } catch {
    return { ...base, status: "unclear", httpStatus: null };
  }
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    })
  );
  return out;
}

/**
 * Never throws. `declared` is the Sitemap: lines from robots.txt; when empty, /sitemap.xml is tried
 * (the analysis then reports source "default" and its absence is not a sitemap defect: the missing
 * directive is counted by GEO-202).
 */
export async function analyzeSitemaps(origin: string, declared: string[], deps: SitemapDeps = {}): Promise<SitemapAnalysis> {
  const d = {
    fetchImpl: deps.fetchImpl ?? fetch,
    allowUrl: deps.allowUrl ?? (async (u: string) => (await checkPublicUrl(u)).ok),
    now: deps.now ?? (() => new Date()),
  };
  const source: SitemapAnalysis["source"] = declared.length > 0 ? "robots" : "default";
  const sitemapUrl = declared[0] ?? `${origin}/sitemap.xml`;
  const out: SitemapAnalysis = {
    source, sitemapUrl, httpStatus: 0, kind: null, xmlValid: null, xmlErrors: [], truncated: false,
    urlCount: 0, childSitemaps: 0, childrenRead: 0, childrenFailed: 0, limitExceeded: false,
    lastmodTotal: 0, lastmodInvalid: 0, offHostUrls: 0, sample: [], testedAt: d.now().toISOString(),
  };

  const first = await fetchText(sitemapUrl, d);
  out.httpStatus = first.status;
  out.truncated = first.truncated;
  if (first.status !== 200 || first.text === null) return out;

  const parsed = parseSitemapXml(first.text);
  out.kind = parsed.kind;
  out.xmlErrors = parsed.xmlErrors;
  out.xmlValid = first.truncated ? null : parsed.xmlErrors.length === 0;

  let urls = parsed.urls;
  if (parsed.kind === "index") {
    out.childSitemaps = parsed.children.length;
    const kids = parsed.children.slice(0, MAX_CHILD_SITEMAPS);
    const results = await Promise.all(kids.map((k) => fetchText(k, d)));
    urls = [];
    results.forEach((r) => {
      if (r.status !== 200 || r.text === null) {
        out.childrenFailed++;
        return;
      }
      out.childrenRead++;
      const p = parseSitemapXml(r.text);
      if (p.xmlErrors.length) {
        out.xmlValid = false;
        out.xmlErrors.push(...p.xmlErrors.slice(0, 1).map((e) => `${e} (in a child sitemap)`));
      }
      urls.push(...p.urls);
    });
  }

  out.urlCount = urls.length;
  out.limitExceeded = urls.length > MAX_URLS_PER_FILE;
  const withLastmod = urls.filter((u) => u.lastmod !== null);
  out.lastmodTotal = withLastmod.length;
  out.lastmodInvalid = withLastmod.filter((u) => !isValidLastmod(u.lastmod!)).length;
  const validDays = withLastmod.filter((u) => isValidLastmod(u.lastmod!)).map((u) => u.lastmod!.slice(0, 10));
  out.lastmodValid = validDays.length;
  out.lastmodDistinctDays = new Set(validDays).size;
  const limit = d.now().getTime() + 86_400_000;
  out.lastmodFuture = withLastmod.filter((u) => isValidLastmod(u.lastmod!) && Date.parse(u.lastmod!.length === 4 ? `${u.lastmod}-01-01` : u.lastmod!.length === 7 ? `${u.lastmod}-01` : u.lastmod!) > limit).length;

  let siteHost = "";
  try {
    siteHost = new URL(origin).hostname.replace(/^www\./, "");
  } catch {}
  const onHost = urls.filter((u) => {
    try {
      return new URL(u.loc).hostname.replace(/^www\./, "") === siteHost;
    } catch {
      return false;
    }
  });
  out.offHostUrls = urls.length - onHost.length;
  out.locs = onHost.slice(0, MAX_LOCS).map((u) => u.loc);
  out.sample = await mapLimit(evenSample(onHost, SAMPLE_SIZE).map((u) => u.loc), SAMPLE_CONCURRENCY, (u) => probeUrl(u, d));
  return out;
}
