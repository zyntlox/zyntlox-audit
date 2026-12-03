/**
 * hreflang annotations read from the page's HTML (<link rel="alternate" hreflang="...">), checked
 * against the rules in Google's "Tell Google about localized versions of your page":
 *  - each version lists itself as well as all the others (self-reference);
 *  - language codes are two-letter ISO 639-1 and region codes two-letter ISO 3166-1 Alpha 2, and a
 *    region cannot stand alone; "x-default" is the reserved fallback value;
 *  - the reserved region values EU, UN and UK have no effect on Google Search.
 * Only the format of a code is checked, not that the code exists. Return links (page B pointing back
 * to page A) need B's HTML and are not checked here.
 */

export interface HreflangEntry {
  lang: string;
  href: string;
}

export interface HreflangAnalysis {
  count: number;
  /** Codes that are not "x-default", a two-letter language, or language-REGION. */
  invalid: string[];
  /** Codes whose region is EU, UN or UK, which Google documents as having no effect. */
  reservedRegion: string[];
  /** True when one of the annotations points at this page. */
  selfReference: boolean;
  xDefault: boolean;
  /** hreflang values listed more than once with different URLs. */
  conflicts: string[];
}

const FORMAT = /^[a-z]{2}(?:-[a-z]{2})?$/i;
const RESERVED_REGIONS = new Set(["EU", "UN", "UK"]);

function key(url: string): string | null {
  try {
    const u = new URL(url);
    u.hash = "";
    return (u.protocol + "//" + u.host.replace(/^www\./i, "") + u.pathname.replace(/\/+$/, "") + u.search).toLowerCase();
  } catch {
    return null;
  }
}

/** `selfUrls` are the addresses that count as "this page": the fetched URL and its canonical. */
export function analyseHreflang(entries: HreflangEntry[], pageUrl: string, selfUrls: string[] = []): HreflangAnalysis | null {
  if (entries.length === 0) return null;
  const selves = new Set([pageUrl, ...selfUrls].map(key).filter((k): k is string => k !== null));
  const invalid: string[] = [];
  const reservedRegion: string[] = [];
  const byLang = new Map<string, Set<string>>();
  let selfReference = false;
  let xDefault = false;

  for (const { lang, href } of entries) {
    const code = lang.trim();
    const lower = code.toLowerCase();
    if (lower === "x-default") xDefault = true;
    else if (!FORMAT.test(code)) invalid.push(code);
    else {
      const region = code.split("-")[1];
      if (region && RESERVED_REGIONS.has(region.toUpperCase())) reservedRegion.push(code);
    }
    let abs: string | null = null;
    try {
      abs = new URL(href, pageUrl).href;
    } catch {}
    const k = abs ? key(abs) : null;
    if (k && selves.has(k)) selfReference = true;
    const set = byLang.get(lower) ?? new Set<string>();
    if (k) set.add(k);
    byLang.set(lower, set);
  }
  const conflicts = [...byLang.entries()].filter(([, urls]) => urls.size > 1).map(([lang]) => lang);
  return { count: entries.length, invalid, reservedRegion, selfReference, xDefault, conflicts };
}
