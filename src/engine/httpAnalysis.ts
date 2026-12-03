import { connect } from "node:tls";
import { checkPublicUrl } from "./urlSafety";
import { timeoutSignal } from "./fetchTimeout";

/**
 * HTTP and server-response analysis (roadmap Stage 2, module 3). Every value is measured from real
 * requests made with an ordinary browser user-agent, so it describes what the SERVER does for
 * anyone. What a specific crawler's user-agent receives is the separate simulated-access test
 * (GEO-120); a 403 here is therefore "inconclusive", never proof the site is broken.
 *
 * Limits: one vantage point (our server), one measurement moment, three latency samples. The
 * latency is the time to response headers from our data centre, not what a visitor experiences.
 */

const HOP_TIMEOUT_MS = 6000;
const TOTAL_BUDGET_MS = 20_000;
const MAX_HOPS = 8;
const LATENCY_SAMPLES = 3;
const UA = "Mozilla/5.0 (compatible; ZyntloxAudit/2.3; +https://zyntlox.com)";

export interface Hop {
  url: string;
  status: number;
  location: string | null;
  ms: number;
}

export interface CertInfo {
  authorized: boolean;
  authorizationError: string | null;
  validTo: string | null;
  daysLeft: number | null;
  issuer: string | null;
}

export interface HttpAnalysis {
  testedAt: string;
  startUrl: string;
  /** Every response from the start URL to the last one; all but the last are redirects. */
  chain: Hop[];
  /** "ok" = a non-redirect response was reached. */
  chainOutcome: "ok" | "loop" | "too_many" | "error" | "timeout" | "blocked";
  redirectCount: number;
  finalUrl: string | null;
  /** Status of the last response; null when none was received. */
  finalStatus: number | null;
  contentType: string | null;
  contentEncoding: string | null;
  contentLength: number | null;
  cacheControl: string | null;
  etag: string | null;
  lastModified: string | null;
  xRobotsTag: string | null;
  server: string | null;
  /** Milliseconds to response headers, one value per sample of the final URL. */
  latencySamplesMs: number[];
  /** What plain http:// does. null when it was not probed. */
  httpProbe: {
    reached: boolean;
    firstStatus: number | null;
    firstLocation: string | null;
    reachedHttps: boolean;
    finalStatus: number | null;
  } | null;
  cert: CertInfo | null;
  /** What the site answers for a made-up path on the same origin. null when it was not probed. */
  notFoundProbe: {
    url: string;
    outcome: "ok" | "blocked" | "timeout" | "error";
    status: number | null;
    location: string | null;
    /** When the first answer was a redirect: where up to 3 further hops ended (status null if they could not be followed). */
    followed?: { finalStatus: number | null; finalUrl: string; hops: number } | null;
  } | null;
}

/** A fixed, deliberately unlikely path: the same request every audit, so results are comparable. */
export const NOT_FOUND_PROBE_PATH = "/zyntlox-404-probe-7f3a9c/";

export interface HttpDeps {
  fetchImpl?: typeof fetch;
  allowUrl?: (url: string) => Promise<boolean>;
  certImpl?: (host: string, port: number) => Promise<CertInfo | null>;
  now?: () => Date;
}

/** Reads the certificate the site presents, without trusting it: validity is reported, not assumed. */
export function observeCertificate(host: string, port: number, nowMs = Date.now()): Promise<CertInfo | null> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, servername: host, timeout: 8000, rejectUnauthorized: false }, () => {
      const c = socket.getPeerCertificate();
      const validTo = c && c.valid_to ? new Date(c.valid_to) : null;
      const issuerOrg = c?.issuer ? (c.issuer.O ?? c.issuer.CN ?? null) : null;
      const info: CertInfo = {
        authorized: socket.authorized,
        authorizationError: socket.authorized ? null : String(socket.authorizationError ?? "unknown"),
        validTo: validTo && !Number.isNaN(validTo.getTime()) ? validTo.toISOString() : null,
        daysLeft: validTo && !Number.isNaN(validTo.getTime()) ? Math.floor((validTo.getTime() - nowMs) / 86_400_000) : null,
        issuer: Array.isArray(issuerOrg) ? issuerOrg[0] : issuerOrg,
      };
      socket.end();
      resolve(info);
    });
    socket.on("error", () => resolve(null));
    socket.on("timeout", () => {
      socket.destroy();
      resolve(null);
    });
  });
}

type Fetcher = {
  fetchImpl: typeof fetch;
  allowUrl: (url: string) => Promise<boolean>;
  now: () => Date;
  deadline: number;
};

async function oneRequest(f: Fetcher, url: string): Promise<{ hop: Hop; headers: Headers } | "blocked" | "timeout" | "error"> {
  if (Date.now() > f.deadline) return "timeout";
  if (!(await f.allowUrl(url))) return "blocked";
  const started = Date.now();
  try {
    const res = await f.fetchImpl(url, {
      redirect: "manual",
      headers: { "User-Agent": UA, Accept: "text/html,*/*", "Accept-Encoding": "gzip, br" },
      signal: timeoutSignal(HOP_TIMEOUT_MS),
    });
    const ms = Date.now() - started; // time to response headers
    await res.body?.cancel().catch(() => {});
    return { hop: { url, status: res.status, location: res.headers.get("location"), ms }, headers: res.headers };
  } catch (e) {
    return e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "timeout" : "error";
  }
}

const resolveLoc = (loc: string, base: string): string | null => {
  try {
    return new URL(loc, base).href;
  } catch {
    return null;
  }
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};

export { median };

/** Never throws. */
export async function analyzeHttp(startUrl: string, deps: HttpDeps = {}): Promise<HttpAnalysis> {
  const now = deps.now ?? (() => new Date());
  const f: Fetcher = {
    fetchImpl: deps.fetchImpl ?? fetch,
    allowUrl: deps.allowUrl ?? (async (u) => (await checkPublicUrl(u)).ok),
    now,
    deadline: Date.now() + TOTAL_BUDGET_MS,
  };
  const out: HttpAnalysis = {
    testedAt: now().toISOString(), startUrl, chain: [], chainOutcome: "error", redirectCount: 0, finalUrl: null, finalStatus: null,
    contentType: null, contentEncoding: null, contentLength: null, cacheControl: null, etag: null, lastModified: null,
    xRobotsTag: null, server: null, latencySamplesMs: [], httpProbe: null, cert: null, notFoundProbe: null,
  };

  // 1. The redirect chain from the submitted URL.
  let current = startUrl;
  const seen = new Set<string>();
  let lastHeaders: Headers | null = null;
  for (let i = 0; i <= MAX_HOPS; i++) {
    if (seen.has(current)) {
      out.chainOutcome = "loop";
      break;
    }
    seen.add(current);
    const r = await oneRequest(f, current);
    if (typeof r === "string") {
      out.chainOutcome = r;
      break;
    }
    out.chain.push(r.hop);
    const next = r.hop.status >= 300 && r.hop.status < 400 && r.hop.location ? resolveLoc(r.hop.location, current) : null;
    if (!next) {
      out.chainOutcome = "ok";
      lastHeaders = r.headers;
      break;
    }
    if (i === MAX_HOPS) {
      out.chainOutcome = "too_many";
      break;
    }
    current = next;
  }
  out.redirectCount = out.chain.filter((h) => h.status >= 300 && h.status < 400 && h.location).length;
  const last = out.chain[out.chain.length - 1];
  if (last && out.chainOutcome === "ok") {
    out.finalUrl = last.url;
    out.finalStatus = last.status;
    out.latencySamplesMs.push(last.ms);
  }
  if (lastHeaders) {
    const h = lastHeaders;
    const len = Number(h.get("content-length"));
    out.contentType = h.get("content-type");
    out.contentEncoding = h.get("content-encoding");
    out.contentLength = Number.isFinite(len) && h.get("content-length") !== null ? len : null;
    out.cacheControl = h.get("cache-control");
    out.etag = h.get("etag");
    out.lastModified = h.get("last-modified");
    out.xRobotsTag = h.get("x-robots-tag");
    out.server = h.get("server");
  }

  // 2. Latency: further samples of the final URL (the first sample came from the chain).
  if (out.finalUrl && out.finalStatus !== null && out.finalStatus < 400) {
    for (let i = 1; i < LATENCY_SAMPLES; i++) {
      const r = await oneRequest(f, out.finalUrl);
      if (typeof r !== "string") out.latencySamplesMs.push(r.hop.ms);
    }
  }

  // 3. What plain http:// does, and the certificate. Both are independent of the chain above.
  let host = "";
  let httpsPort = 443;
  try {
    const u = new URL(out.finalUrl ?? startUrl);
    host = u.hostname;
    if (u.protocol === "https:") httpsPort = Number(u.port) || 443;
  } catch {}
  if (host) {
    const [probe, cert, nf] = await Promise.all([
      probeHttp(f, host),
      (out.finalUrl ?? startUrl).startsWith("https:") ? (deps.certImpl ?? ((h, p) => observeCertificate(h, p, now().getTime())))(host, httpsPort) : Promise.resolve(null),
      probeNotFound(f, out.finalUrl ?? startUrl),
    ]);
    out.httpProbe = probe;
    out.cert = cert;
    out.notFoundProbe = nf;
  }
  return out;
}

async function probeNotFound(f: Fetcher, base: string): Promise<NonNullable<HttpAnalysis["notFoundProbe"]>> {
  let url: string;
  try {
    url = new URL(NOT_FOUND_PROBE_PATH, base).toString();
  } catch {
    return { url: base, outcome: "error", status: null, location: null };
  }
  // One request, redirects NOT followed: a redirect is itself the answer being measured.
  const r = await oneRequest(f, url);
  if (typeof r === "string") return { url, outcome: r, status: null, location: null };
  const first = { url, outcome: "ok" as const, status: r.hop.status, location: r.hop.location };
  if (!(r.hop.status >= 300 && r.hop.status < 400 && r.hop.location)) return first;
  // The first answer is a redirect: follow up to 3 more hops (each checked by oneRequest's URL guard) to see
  // what the made-up path finally answers, since a redirect to a 404 is fine and a redirect to a live page is a soft 404.
  let cur = resolveLoc(r.hop.location, url);
  let hops = 1;
  let finalStatus: number | null = null;
  while (cur && hops <= 3) {
    const n = await oneRequest(f, cur);
    if (typeof n === "string") { finalStatus = null; break; }
    finalStatus = n.hop.status;
    if (n.hop.status >= 300 && n.hop.status < 400 && n.hop.location) { cur = resolveLoc(n.hop.location, cur); hops++; continue; }
    break;
  }
  const done = finalStatus !== null && !(finalStatus >= 300 && finalStatus < 400);
  return { ...first, followed: { finalStatus: done ? finalStatus : null, finalUrl: cur ?? url, hops } };
}

async function probeHttp(f: Fetcher, host: string): Promise<NonNullable<HttpAnalysis["httpProbe"]>> {
  const res = { reached: false, firstStatus: null as number | null, firstLocation: null as string | null, reachedHttps: false, finalStatus: null as number | null };
  let url = `http://${host}/`;
  for (let i = 0; i < 4; i++) {
    const r = await oneRequest(f, url);
    if (typeof r === "string") return res;
    res.reached = true;
    if (i === 0) {
      res.firstStatus = r.hop.status;
      res.firstLocation = r.hop.location;
    }
    res.finalStatus = r.hop.status;
    const next = r.hop.status >= 300 && r.hop.status < 400 && r.hop.location ? resolveLoc(r.hop.location, url) : null;
    if (!next) return res;
    if (next.startsWith("https:")) {
      res.reachedHttps = true;
      return res;
    }
    url = next;
  }
  return res;
}
