import { connect } from "node:tls";
import type { ForensicData } from "../engine/types";
import { timeoutSignal } from "../engine/fetchTimeout";
import { evaluateRobotsText } from "../engine/robotsParser";

export const USER_AGENT = "zyntlox-audit/0.1 (+https://zyntlox.com)";
/** The robots.txt product token our crawler answers to (used by --respect-robots). */
export const ROBOTS_TOKEN = "ZyntloxAudit";
const TIMEOUT_MS = 15000;

export interface CollectDeps {
  /** Obey robots.txt for ROBOTS_TOKEN: fetch it first and do not request a page it disallows. */
  respectRobots?: boolean;
  fetchImpl?: typeof fetch;
  tlsProtocol?: (host: string, port: number) => Promise<string | null>;
}

export type Collected =
  | { ok: true; finalUrl: string; forensic: ForensicData; text: string; html: string; notes: string[] }
  | { ok: false; error: string; blockedByRobots?: { rule: string | null; robotsStatus: number } };

/** Negotiated TLS protocol as "TLS 1.3", or null if it could not be observed. */
export function observeTls(host: string, port: number): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, servername: host, timeout: 8000 }, () => {
      const p = socket.getProtocol();
      socket.end();
      resolve(p ? p.replace(/^TLSv/, "TLS ") : null);
    });
    socket.on("error", () => resolve(null));
    socket.on("timeout", () => {
      socket.destroy();
      resolve(null);
    });
  });
}

export function extractJsonLd(html: string): unknown[] {
  const out: unknown[] = [];
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const raw = m[1].trim();
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw));
    } catch {
      out.push({ error: "Invalid JSON-LD syntax" });
    }
  }
  return out;
}

/** Visible-ish text of a page, for counting figures. Scripts, styles and tags are dropped. */
export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseSitemaps(robotsText: string | null): string[] {
  if (!robotsText) return [];
  return [...robotsText.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]);
}

async function get(fetchImpl: typeof fetch, url: string): Promise<{ status: number; text: string | null; finalUrl: string }> {
  try {
    const res = await fetchImpl(url, {
      redirect: "follow",
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,text/plain,*/*" },
      signal: timeoutSignal(TIMEOUT_MS),
    });
    const text = res.status === 200 ? await res.text() : null;
    return { status: res.status, text, finalUrl: res.url || url };
  } catch {
    // status 0 = network error or timeout: the engine reports robots.txt as unreadable, never "allowed".
    return { status: 0, text: null, finalUrl: url };
  }
}

/**
 * Whether ROBOTS_TOKEN may fetch `path`, per RFC 9309: a readable robots.txt is evaluated; a 4xx answer
 * means no rules (allowed); a 5xx answer or an unreachable file means the site is treated as closed.
 */
export function robotsVerdict(status: number, text: string | null, path: string): { allowed: boolean; rule: string | null } {
  if (status >= 200 && status < 300 && text !== null) {
    const d = evaluateRobotsText(text, ROBOTS_TOKEN, path || "/");
    return { allowed: d.allowed, rule: d.rule ? `${d.rule.type}: ${d.rule.pattern} (line ${d.rule.line})` : null };
  }
  if (status >= 400 && status < 500) return { allowed: true, rule: null };
  return { allowed: false, rule: `robots.txt unavailable (HTTP ${status || "network error"})` };
}

export async function collect(inputUrl: string, deps: CollectDeps = {}): Promise<Collected> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const tls = deps.tlsProtocol ?? observeTls;

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(inputUrl) ? inputUrl : `https://${inputUrl}`);
  } catch {
    return { ok: false, error: `"${inputUrl}" is not a valid URL.` };
  }

  if (deps.respectRobots) {
    const r = await get(fetchImpl, `${url.origin}/robots.txt`);
    const verdict = robotsVerdict(r.status, r.text, url.pathname + url.search);
    if (!verdict.allowed) {
      return { ok: false, error: `${url.host} disallows our crawler (${ROBOTS_TOKEN}) in robots.txt, so the page was not requested.`, blockedByRobots: { rule: verdict.rule, robotsStatus: r.status } };
    }
  }
  const page = await get(fetchImpl, url.href);
  if (page.status !== 200 || page.text === null) {
    return {
      ok: false,
      error:
        page.status === 0
          ? `Could not reach ${url.host} (network error or timeout).`
          : `The page returned HTTP ${page.status}, so it cannot be audited. Some sites block automated requests.`,
    };
  }

  const final = new URL(page.finalUrl);
  const origin = final.origin;
  const [robots, llms, tlsProtocol] = await Promise.all([
    get(fetchImpl, `${origin}/robots.txt`),
    get(fetchImpl, `${origin}/llms.txt`),
    final.protocol === "https:" ? tls(final.hostname, Number(final.port) || 443) : Promise.resolve(null),
  ]);

  const forensic: ForensicData = {
    server: { status: page.status, tlsProtocol, headers: {} },
    robots: { status: robots.status, rawText: robots.text, sitemapsFound: parseSitemaps(robots.text) },
    llmsTxt: { status: llms.status, rawText: llms.text },
    schemas: extractJsonLd(page.text),
  };

  return {
    ok: true,
    finalUrl: page.finalUrl,
    forensic,
    text: htmlToText(page.text),
    html: page.text,
    notes: [
      "The page was fetched without running JavaScript, so structured data or text added by scripts is not seen.",
      "Crawler results show what robots.txt allows. They do not show whether an AI engine visits or cites the site, or whether a firewall blocks it.",
    ],
  };
}
