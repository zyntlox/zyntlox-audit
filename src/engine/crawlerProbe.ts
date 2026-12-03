import { CONTROL_USER_AGENT, CRAWLER_REGISTRY, CrawlerEntry } from "./crawlerRegistry";
import { evaluateRobotsAccess } from "./robotsParser";
import type { CrawlerProbe, CrawlerProbeStatus } from "./types";
import { timeoutSignal } from "./fetchTimeout";

/**
 * Simulated crawler access test (roadmap Stage 1).
 *
 * For each crawler in the registry we request the page with that crawler's user-agent string,
 * and once with a normal browser user agent as a control. Comparing the two is what lets us say
 * "this server treats the crawler differently" instead of calling every failed request a block.
 *
 * What this proves: how the server answers a request that LOOKS like the crawler.
 * What it does not prove: that the real crawler visited, or is treated the same (real crawlers
 * come from published IP ranges, which a firewall may verify). Reports must say so.
 */

export interface ProbeDeps {
  fetchImpl?: typeof fetch;
  /** Return false to refuse a URL (private address, bad scheme). Applied to every redirect hop. */
  allowUrl?: (url: string) => boolean | Promise<boolean>;
  now?: () => Date;
  timeoutMs?: number;
  maxRedirects?: number;
  concurrency?: number;
}

interface RawResult {
  status: number | null;
  ms: number | null;
  redirects: { url: string; status: number }[];
  finalUrl: string | null;
  cdnHints: string[];
  error?: string;
}

const CDN_HEADERS: [string, string][] = [
  ["cf-ray", "Cloudflare (cf-ray)"],
  ["cf-mitigated", "Cloudflare challenge (cf-mitigated)"],
  ["x-sucuri-id", "Sucuri"],
  ["x-akamai-request-id", "Akamai"],
  ["x-amz-cf-id", "Amazon CloudFront"],
  ["x-vercel-id", "Vercel"],
  ["x-datadome", "DataDome"],
  ["x-iinfo", "Imperva"],
];

function cdnHintsOf(headers: Headers): string[] {
  const hints = new Set<string>();
  for (const [h, label] of CDN_HEADERS) if (headers.get(h) !== null) hints.add(label);
  const server = headers.get("server");
  if (server && /cloudflare|akamai|sucuri|imperva|incapsula|cloudfront/i.test(server)) hints.add(`server: ${server}`);
  return [...hints];
}

async function request(url: string, userAgent: string, deps: Required<Pick<ProbeDeps, "fetchImpl" | "timeoutMs" | "maxRedirects">> & Pick<ProbeDeps, "allowUrl">): Promise<RawResult> {
  const redirects: { url: string; status: number }[] = [];
  const started = Date.now();
  let current = url;
  let hints: string[] = [];
  try {
    for (let hop = 0; hop <= deps.maxRedirects; hop++) {
      if (deps.allowUrl && !(await deps.allowUrl(current))) {
        return { status: null, ms: null, redirects, finalUrl: current, cdnHints: hints, error: `Redirect target was refused by the safety check: ${current}` };
      }
      const res = await deps.fetchImpl(current, {
        redirect: "manual",
        headers: { "User-Agent": userAgent, Accept: "text/html,*/*" },
        signal: timeoutSignal(deps.timeoutMs),
      });
      hints = [...new Set([...hints, ...cdnHintsOf(res.headers)])];
      await res.body?.cancel().catch(() => {});
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        redirects.push({ url: current, status: res.status });
        try {
          current = new URL(location, current).href;
        } catch {
          return { status: res.status, ms: Date.now() - started, redirects, finalUrl: current, cdnHints: hints, error: "Invalid redirect location." };
        }
        continue;
      }
      return { status: res.status, ms: Date.now() - started, redirects, finalUrl: current, cdnHints: hints };
    }
    return { status: null, ms: Date.now() - started, redirects, finalUrl: current, cdnHints: hints, error: `More than ${deps.maxRedirects} redirects (possible loop).` };
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return { status: null, ms: null, redirects, finalUrl: current, cdnHints: hints, error: timedOut ? "Request timed out." : "Network error." };
  }
}

// Statuses that servers and firewalls use to refuse a client by identity or behaviour.
const REFUSAL_STATUSES = new Set([401, 403, 406, 429]);

/** Pure classification. Kept separate so every branch is unit-testable without a network. */
export function classifyProbe(input: {
  kind: CrawlerEntry["kind"];
  robotsState: "allowed" | "blocked" | "inconclusive";
  bot: RawResult | null;
  controlStatus: number | null;
}): { status: CrawlerProbeStatus; evidence: string } {
  const { kind, robotsState, bot, controlStatus } = input;

  if (kind === "control_token") {
    return { status: "Not tested", evidence: "This is a robots.txt control token, not a crawler. It sends no requests, so only its robots.txt permission applies." };
  }
  if (!bot) return { status: "Not tested", evidence: "No request was made." };

  const http = bot.status === null ? "no HTTP response" : `HTTP ${bot.status}`;
  if (robotsState === "blocked") {
    return { status: "Blocked by robots.txt", evidence: `robots.txt disallows this crawler. For comparison the simulated request got ${http}.` };
  }
  if (bot.status === null) {
    return { status: "Inconclusive", evidence: `${bot.error ?? "The request failed."} This says nothing about whether the crawler is blocked.` };
  }
  if (bot.status >= 200 && bot.status < 300) {
    if (bot.redirects.length > 0) {
      return { status: "Redirected", evidence: `${bot.redirects.length} redirect(s) to ${bot.finalUrl}, final response HTTP ${bot.status}.` };
    }
    return { status: "Accessible", evidence: `HTTP ${bot.status} for the simulated crawler request.` };
  }
  if (REFUSAL_STATUSES.has(bot.status)) {
    if (controlStatus !== null && controlStatus >= 200 && controlStatus < 300) {
      const cdn = bot.cdnHints.length ? ` Response carried: ${bot.cdnHints.join(", ")}.` : "";
      return { status: "Blocked by server/CDN", evidence: `The crawler user agent got HTTP ${bot.status} while a normal browser user agent got HTTP ${controlStatus}.${cdn}` };
    }
    if (controlStatus === null) {
      return { status: "Inconclusive", evidence: `The crawler user agent got HTTP ${bot.status}, but the browser control request failed, so a crawler-specific block cannot be confirmed.` };
    }
    return { status: "HTTP error", evidence: `HTTP ${bot.status}, and a normal browser user agent got HTTP ${controlStatus} too. This is not specific to the crawler.` };
  }
  return { status: "HTTP error", evidence: `HTTP ${bot.status} for the simulated crawler request${controlStatus !== null ? ` (browser control: HTTP ${controlStatus})` : ""}.` };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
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

export async function probeCrawlers(
  url: string,
  robots: { status: number; rawText: string | null } | null | undefined,
  deps: ProbeDeps = {},
  registry: CrawlerEntry[] = CRAWLER_REGISTRY
): Promise<CrawlerProbe[]> {
  const cfg = {
    fetchImpl: deps.fetchImpl ?? fetch,
    allowUrl: deps.allowUrl,
    timeoutMs: deps.timeoutMs ?? 8000,
    maxRedirects: deps.maxRedirects ?? 5,
  };
  const now = deps.now ?? (() => new Date());

  const control = await request(url, CONTROL_USER_AGENT, cfg);
  const controlStatus = control.status;
  let path = "/";
  try {
    const u = new URL(url);
    path = (u.pathname || "/") + u.search;
  } catch {}

  return mapLimit(registry, deps.concurrency ?? 6, async (entry): Promise<CrawlerProbe> => {
    const access = evaluateRobotsAccess(robots, entry.token, path);
    const bot = entry.kind === "crawler" && entry.userAgent ? await request(url, entry.userAgent, cfg) : null;
    const verdict = classifyProbe({ kind: entry.kind, robotsState: access.state, bot, controlStatus });
    // An unreadable robots.txt is reported as such, not folded into the HTTP verdict.
    const robotsNote = access.state === "inconclusive" ? ` robots.txt permission is unknown: ${access.evidence}` : "";
    return {
      crawlerId: entry.id,
      provider: entry.provider,
      name: entry.name,
      token: entry.token,
      requestedUrl: url,
      userAgent: entry.userAgent,
      userAgentSource: entry.userAgentSource,
      robots: { state: access.state, evidence: access.evidence },
      httpStatus: bot?.status ?? null,
      responseMs: bot?.ms ?? null,
      redirects: bot?.redirects ?? [],
      finalUrl: bot?.finalUrl ?? null,
      controlStatus,
      cdnHints: bot?.cdnHints ?? [],
      status: verdict.status,
      evidence: verdict.evidence + robotsNote,
      testedAt: now().toISOString(),
    };
  });
}
