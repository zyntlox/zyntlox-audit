/**
 * Robots meta tag / X-Robots-Tag directives, read with the list Google documents (ZGI 3.7).
 * Pure and deterministic. Source: Google Search Central, "Robots meta tag, data-nosnippet, and
 * X-Robots-Tag specifications": the valid directives, that unavailable_after is ignored without a
 * valid date, that noarchive, nocache and nositelinkssearchbox are ignored, and that when rules
 * conflict the most restrictive one applies.
 */

export const DOCUMENTED_DIRECTIVES = new Set(["all", "noindex", "nofollow", "none", "nosnippet", "indexifembedded", "notranslate", "noimageindex", "max-snippet", "max-image-preview", "max-video-preview", "unavailable_after"]);
/** Google says it does not use these and ignores them. */
export const IGNORED_DIRECTIVES = new Set(["noarchive", "nocache", "nositelinkssearchbox"]);
/** Common in the wild, but not in Google's list of directives. */
export const UNLISTED_COMMON = new Set(["index", "follow"]);

export interface Directive {
  name: string;
  value: string | null;
}

export interface ParsedDirectives {
  directives: Directive[];
  /** The value after unavailable_after:, as written; null when the directive is absent. */
  unavailableAfter: string | null;
}

const ANY_NAME = [...DOCUMENTED_DIRECTIVES, ...IGNORED_DIRECTIVES, ...UNLISTED_COMMON].join("|");

/** The date after `unavailable_after:` may itself contain commas (RFC 850: "Monday, 01-Jan-26 ..."), so it is cut out first. */
function takeUnavailableAfter(value: string): { rest: string; date: string | null } {
  const m = /unavailable_after\s*:\s*/i.exec(value);
  if (!m) return { rest: value, date: null };
  const start = m.index + m[0].length;
  const tail = value.slice(start);
  const end = new RegExp(`,\\s*(?:${ANY_NAME})\\b`, "i").exec(tail);
  const date = (end ? tail.slice(0, end.index) : tail).trim();
  const rest = value.slice(0, m.index) + (end ? tail.slice(end.index) : "");
  return { rest, date: date || null };
}

export function parseRobotsDirectives(value: string | null | undefined): ParsedDirectives {
  if (!value) return { directives: [], unavailableAfter: null };
  const { rest, date } = takeUnavailableAfter(value);
  const directives: Directive[] = rest
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => {
      const i = t.indexOf(":");
      return i === -1 ? { name: t.toLowerCase(), value: null } : { name: t.slice(0, i).trim().toLowerCase(), value: t.slice(i + 1).trim() };
    });
  if (date !== null) directives.push({ name: "unavailable_after", value: date });
  return { directives, unavailableAfter: date };
}

export interface DirectiveProblems {
  /** Not in Google's list and not a known no-op. */
  unknown: string[];
  /** Google ignores these. */
  ignored: string[];
  /** index or follow: not in Google's list. */
  unlisted: string[];
  /** A documented directive with a value Google's rules do not allow. */
  badValue: string[];
}

export function directiveProblems(p: ParsedDirectives): DirectiveProblems {
  const out: DirectiveProblems = { unknown: [], ignored: [], unlisted: [], badValue: [] };
  for (const d of p.directives) {
    const shown = d.value === null ? d.name : `${d.name}:${d.value}`;
    if (IGNORED_DIRECTIVES.has(d.name)) out.ignored.push(d.name);
    else if (UNLISTED_COMMON.has(d.name)) out.unlisted.push(d.name);
    else if (!DOCUMENTED_DIRECTIVES.has(d.name)) out.unknown.push(shown);
    else if (d.name === "max-snippet" || d.name === "max-video-preview") {
      if (d.value === null || !/^-?\d+$/.test(d.value) || Number(d.value) < -1) out.badValue.push(shown);
    } else if (d.name === "max-image-preview") {
      if (d.value === null || !["none", "standard", "large"].includes(d.value.toLowerCase())) out.badValue.push(shown);
    } else if (d.name === "unavailable_after") {
      /* the date is judged by dateProblem */
    } else if (d.value !== null) out.badValue.push(shown);
  }
  return out;
}

/** Google accepts widely adopted date formats (RFC 822, RFC 850, ISO 8601). Date.parse reads all three shapes; anything it cannot read is "not valid". */
export function validDirectiveDate(s: string): boolean {
  const t = s.trim();
  if (!t) return false;
  return !Number.isNaN(Date.parse(t.replace(/^(\d{4}-\d{2}-\d{2}) (\d)/, "$1T$2")));
}

/** The restrictions a value sets: noindex, nofollow, nosnippet (none = noindex + nofollow; max-snippet:0 = nosnippet). */
export function restrictions(p: ParsedDirectives): Set<string> {
  const r = new Set<string>();
  for (const d of p.directives) {
    if (d.name === "noindex" || d.name === "none") r.add("noindex");
    if (d.name === "nofollow" || d.name === "none") r.add("nofollow");
    if (d.name === "nosnippet" || (d.name === "max-snippet" && d.value === "0")) r.add("nosnippet");
  }
  return r;
}

/** An X-Robots-Tag value may be scoped to a bot ("googlebot: noindex, otherbot: nofollow"). Only unscoped parts and googlebot parts are kept. */
export function headerValueForGoogle(value: string | null | undefined): string {
  if (!value) return "";
  const { rest, date } = takeUnavailableAfter(value);
  let scope: string | null = null;
  const kept: string[] = [];
  for (const raw of rest.split(",")) {
    let t = raw.trim();
    const m = /^([a-z][\w-]*)\s*:\s*(.*)$/i.exec(t);
    if (m && !DOCUMENTED_DIRECTIVES.has(m[1].toLowerCase()) && !IGNORED_DIRECTIVES.has(m[1].toLowerCase()) && !UNLISTED_COMMON.has(m[1].toLowerCase())) {
      scope = m[1].toLowerCase();
      t = m[2].trim();
    }
    if (t && (scope === null || scope === "googlebot")) kept.push(t);
  }
  if (date) kept.push(`unavailable_after: ${date}`);
  return kept.join(", ");
}
