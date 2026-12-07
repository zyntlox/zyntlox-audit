/**
 * The cheap scan ("delta"): three requests per domain (robots.txt, then the start page and /llms.txt), and everything
 * valuable that those three answers contain is kept. It reads robots.txt first and, if robots.txt disallows our
 * crawler (ZyntloxAudit) or cannot be read, it requests nothing else.
 *
 * Kept: the robots.txt text (capped at 512 KiB) and its hash; per-crawler robots verdicts; Content-Signal and
 * Content-Usage lines; sitemap addresses; the /llms.txt text (capped at 100 KiB); the start page's status, final
 * address, a chosen set of response headers and timings; and facts read from its HTML (title, description, language,
 * canonical, meta robots, Open Graph, heading and link counts, readable text size, JSON-LD types). The HTML itself is not kept.
 */
import { createHash } from "node:crypto";
import { USER_AGENT, extractJsonLd, parseSitemaps, robotsVerdict } from "../cli/collect";
import { analyzePageStructure } from "../engine/pageStructure";
import { CRAWLER_REGISTRY } from "../engine/crawlerRegistry";
import { evaluateRobotsAccess } from "../engine/robotsParser";

export const ROBOTS_CAP = 512 * 1024;
export const LLMS_CAP = 100 * 1024;
export const HTML_CAP = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

export const KEPT_HEADERS = ["server", "x-powered-by", "via", "content-type", "content-encoding", "x-robots-tag", "cache-control", "link", "content-length"] as const;

export interface Fetched {
  status: number;
  /** False when the request itself failed (network error, timeout): status is 0. */
  text: string | null;
  bytes: number;
  truncated: boolean;
  finalUrl: string;
  redirected: boolean;
  headers: Record<string, string>;
  hsts: boolean;
  ms: number;
}

/** One GET, body read up to `cap` bytes. Never throws. */
export async function fetchCapped(fetchImpl: typeof fetch, url: string, cap: number, accept: string): Promise<Fetched> {
  const started = Date.now();
  try {
    const res = await fetchImpl(url, { redirect: "follow", headers: { "User-Agent": USER_AGENT, Accept: accept }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const headers: Record<string, string> = {};
    for (const h of KEPT_HEADERS) {
      const v = res.headers.get(h);
      if (v) headers[h] = v.slice(0, 300);
    }
    let text: string | null = null;
    let bytes = 0;
    let truncated = false;
    if (res.status === 200 && res.body) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        chunks.push(value);
        if (bytes >= cap) { truncated = true; await reader.cancel().catch(() => {}); break; }
      }
      text = Buffer.concat(chunks).subarray(0, cap).toString("utf8");
    } else if (res.status === 200) text = await res.text();
    return { status: res.status, text, bytes, truncated, finalUrl: res.url || url, redirected: res.redirected, headers, hsts: res.headers.has("strict-transport-security"), ms: Date.now() - started };
  } catch {
    return { status: 0, text: null, bytes: 0, truncated: false, finalUrl: url, redirected: false, headers: {}, hsts: false, ms: Date.now() - started };
  }
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** `Content-Signal:` and `Content-Usage:` lines of robots.txt, as written. */
export function robotsPolicyLines(text: string | null, field: "content-signal" | "content-usage"): string[] {
  if (!text) return [];
  const re = new RegExp(`^\\s*${field}\\s*:\\s*(.*?)\\s*$`, "gim");
  return [...text.matchAll(re)].map((m) => m[1].slice(0, 300)).slice(0, 20);
}

/** Every @type found in JSON-LD blocks, including inside @graph and nested objects. */
export function jsonLdTypes(blocks: unknown[]): string[] {
  const out = new Set<string>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 6 || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    const o = v as Record<string, unknown>;
    const t = o["@type"];
    if (typeof t === "string") out.add(t); else if (Array.isArray(t)) for (const x of t) if (typeof x === "string") out.add(x);
    for (const k of Object.keys(o)) if (k !== "@context") walk(o[k], depth + 1);
  };
  for (const b of blocks) walk(b, 0);
  return [...out].sort().slice(0, 40);
}

/** What the start page's HTML says about itself. Null fields mean "not found", never "false". */
export function pageSignals(html: string, url: string): Record<string, unknown> {
  const s = analyzePageStructure(html, url);
  const types = jsonLdTypes(extractJsonLd(html));
  if (!s) return { jsonLdTypes: types };
  return {
    title: s.title, metaDescription: s.metaDescription, lang: s.lang, metaRobots: s.metaRobots,
    canonical: s.canonical?.resolved ?? s.canonical?.href ?? null, canonicalIsSelf: s.canonical?.sameAsPage ?? null,
    ogTitle: s.ogTitle, ogSiteName: s.ogSiteName, viewport: s.viewport ?? null,
    h1Count: s.h1Count, headingCount: s.headingCount,
    links: s.links, aboutLink: s.aboutLink, contactLink: s.contactLink,
    images: s.images, semantic: s.semantic,
    readableChars: s.readableChars, wordCount: s.wordCount,
    jsonLdTypes: types,
  };
}

export interface DeltaBase { domain: string; rank: number | null }
export interface DeltaOutcome {
  status: "ok" | "blocked_by_robots" | "robots_unavailable" | "unreachable";
  error?: string;
  result: Record<string, unknown>;
}

export async function deltaMeasure(domain: string, fetchImpl: typeof fetch = fetch): Promise<DeltaOutcome> {
  const origin = `https://${domain}`;
  const robots = await fetchCapped(fetchImpl, `${origin}/robots.txt`, ROBOTS_CAP, "text/plain,*/*");
  const robotsTxt = robots.text;
  const bots: string[] = [];
  const robotsInfo = {
    robotsStatus: robots.status,
    robotsTxt,
    robotsTruncated: robots.truncated,
    robotsBytes: robotsTxt === null ? null : Buffer.byteLength(robotsTxt),
    robotsSha256: robotsTxt === null ? null : sha256(robotsTxt),
    robotsMs: robots.ms,
    contentSignal: robotsPolicyLines(robotsTxt, "content-signal"),
    contentUsage: robotsPolicyLines(robotsTxt, "content-usage"),
    sitemaps: parseSitemaps(robotsTxt).slice(0, 20),
  };
  for (const c of CRAWLER_REGISTRY) if (evaluateRobotsAccess({ status: robots.status, rawText: robotsTxt }, c.token, "/").state === "blocked") bots.push(c.token);
  const base = { ...robotsInfo, botsBlockedByRobots: bots };

  const verdict = robotsVerdict(robots.status, robotsTxt, "/");
  if (!verdict.allowed) {
    const unavailable = verdict.rule?.startsWith("robots.txt unavailable") === true;
    return { status: unavailable ? "robots_unavailable" : "blocked_by_robots", error: verdict.rule ?? undefined, result: { ...base, blockedByRobots: { rule: verdict.rule, robotsStatus: robots.status } } };
  }

  const [page, llms] = await Promise.all([
    fetchCapped(fetchImpl, `${origin}/`, HTML_CAP, "text/html,*/*"),
    fetchCapped(fetchImpl, `${origin}/llms.txt`, LLMS_CAP, "text/plain,*/*"),
  ]);
  const llmsTxt = llms.text;
  const common = {
    ...base,
    llmsTxtStatus: llms.status,
    llmsTxt: llmsTxt === null ? null : llmsTxt.slice(0, LLMS_CAP),
    llmsTxtTruncated: llms.truncated,
    llmsTxtSha256: llmsTxt === null ? null : sha256(llmsTxt),
  };
  if (page.status !== 200 || page.text === null) {
    return {
      status: "unreachable",
      error: page.status === 0 ? `Could not reach ${domain} (network error or timeout).` : `The page returned HTTP ${page.status}.`,
      result: { ...common, httpStatus: page.status, pageMs: page.ms, finalUrl: page.finalUrl, redirected: page.redirected, headers: page.headers },
    };
  }
  return {
    status: "ok",
    result: {
      ...common,
      httpStatus: page.status, pageMs: page.ms, finalUrl: page.finalUrl, redirected: page.redirected,
      headers: page.headers, hsts: page.hsts, htmlBytes: page.bytes, htmlTruncated: page.truncated,
      page: pageSignals(page.text, page.finalUrl),
    },
  };
}
