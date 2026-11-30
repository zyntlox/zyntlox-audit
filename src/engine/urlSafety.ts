import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Zyntlox fetches whatever URL a visitor submits — through a browser fetcher, and directly as
 * the raw-HTML fallback. Without this check that is an open door to the server's own
 * network: `file:///proc/self/environ`, `http://localhost:…`, cloud metadata at
 * 169.254.169.254, or any private-range host behind a public DNS name.
 *
 * ALLOW_PRIVATE_URLS=1 turns the address check off for local testing (auditing a
 * dev server on localhost). Never set it in production.
 */

function isPrivateIPv4Parts(a: number, b: number, c: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, incl. cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) || // IETF protocol assignments / documentation
    (a === 192 && b === 88 && c === 99) || // 6to4 relay anycast
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // documentation
    (a === 203 && b === 0 && c === 113) || // documentation
    a >= 224 // multicast and reserved
  );
}

function isPrivateIPv4(ip: string): boolean {
  const [a, b, c] = ip.split(".").map(Number);
  return isPrivateIPv4Parts(a, b, c);
}

/** Parses an IPv6 literal (no brackets) into 16 bytes, or null. Handles "::" and a trailing dotted IPv4. */
export function parseIPv6(input: string): Uint8Array | null {
  let s = input.toLowerCase().split("%")[0];
  if (isIP(s) !== 6) return null;
  let tail: number[] = [];
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const o = dotted[1].split(".").map(Number);
    tail = [(o[0] << 8) | o[1], (o[2] << 8) | o[3]];
    s = s.slice(0, -dotted[1].length) + "0:0";
  }
  const halves = s.split("::");
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 0) return null;
  const groups = halves.length === 1 ? head : [...head, ...Array(missing).fill("0"), ...rest];
  const words = groups.map((g) => parseInt(g, 16));
  if (tail.length) {
    words[6] = tail[0];
    words[7] = tail[1];
  }
  if (words.length !== 8 || words.some((w) => !Number.isInteger(w) || w < 0 || w > 0xffff)) return null;
  const bytes = new Uint8Array(16);
  words.forEach((w, i) => {
    bytes[i * 2] = w >> 8;
    bytes[i * 2 + 1] = w & 0xff;
  });
  return bytes;
}

function isPrivateIPv6(ip: string): boolean {
  const b = parseIPv6(ip);
  if (!b) return true; // an IPv6 literal we cannot parse is not trusted
  const zeroTo = (n: number) => b.slice(0, n).every((x) => x === 0);
  if (zeroTo(15) && (b[15] === 0 || b[15] === 1)) return true; // :: and ::1
  if (zeroTo(12)) return isPrivateIPv4Parts(b[12], b[13], b[14]); // IPv4-compatible
  // IPv4-mapped. WHATWG URL normalises http://[::ffff:127.0.0.1]/ to ::ffff:7f00:1 (hex), so the
  // embedded address has to be read from the bytes, not matched as dotted text.
  if (zeroTo(10) && b[10] === 0xff && b[11] === 0xff) return isPrivateIPv4Parts(b[12], b[13], b[14]);
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 12).every((x) => x === 0)) {
    return isPrivateIPv4Parts(b[12], b[13], b[14]); // NAT64
  }
  if (b[0] === 0x20 && b[1] === 0x02) return isPrivateIPv4Parts(b[2], b[3], b[4]); // 6to4
  if (b[0] === 0x20 && b[1] === 0x01) {
    if (b[2] === 0 && b[3] === 0) return true; // Teredo
    if (b[2] === 0x0d && b[3] === 0xb8) return true; // documentation
    if (b[2] === 0 && (b[3] & 0xf0) === 0x10) return true; // ORCHID
  }
  if (b[0] === 0x01 && b[1] === 0 && b.slice(2, 8).every((x) => x === 0)) return true; // discard-only
  if ((b[0] & 0xfe) === 0xfc) return true; // unique local
  if (b[0] === 0xfe && (b[1] & 0xc0) >= 0x80) return true; // link-local and site-local
  if (b[0] === 0xff) return true; // multicast
  return false;
}

export function isPrivateAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isPrivateIPv4(ip);
  if (version === 6) return isPrivateIPv6(ip);
  return false;
}

export type UrlCheck = { ok: true; url: string } | { ok: false; error: string };

/** Accepts only http(s) URLs whose host resolves exclusively to public addresses. */
export async function checkPublicUrl(input: unknown): Promise<UrlCheck> {
  if (typeof input !== "string" || !input.trim()) {
    return { ok: false, error: "URL is required" };
  }

  let parsed: URL;
  try {
    parsed = new URL(input.trim());
  } catch {
    return { ok: false, error: "That doesn't look like a valid URL. Please check it and try again." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Only http:// and https:// websites can be analyzed." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "URLs with a username or password can't be analyzed." };
  }

  if (process.env.ALLOW_PRIVATE_URLS === "1") return { ok: true, url: parsed.href };

  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const refused: UrlCheck = {
    ok: false,
    error: "That address points to a private network, so it can't be analyzed. Please use a public website.",
  };
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return refused;
  }

  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = (await lookup(host, { all: true })).map((a) => a.address);
    } catch {
      return { ok: false, error: "Could not find that website. Please check the URL." };
    }
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) return refused;

  return { ok: true, url: parsed.href };
}

/**
 * fetch() that follows redirects itself so every hop is checked. The first URL is assumed to have
 * passed checkPublicUrl already (callers validate user input up front); each redirect target is
 * checked here, so a public page cannot bounce the server onto an internal address.
 * The returned Response reports the final URL in `.url`.
 */
export async function fetchWithPublicRedirects(
  url: string,
  init: RequestInit = {},
  maxRedirects = 5,
  checkHop: (u: string) => Promise<UrlCheck> = checkPublicUrl
): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetch(current, { ...init, redirect: "manual" });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel().catch(() => {});
      const next = await checkHop(new URL(location, current).href);
      if (!next.ok) throw new Error("A redirect to a non-public address was blocked");
      current = next.url;
      continue;
    }
    Object.defineProperty(res, "url", { value: current });
    return res;
  }
  throw new Error("Too many redirects");
}
