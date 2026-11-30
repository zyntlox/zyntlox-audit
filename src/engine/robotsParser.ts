/**
 * robots.txt parsing and matching per RFC 9309 (Robots Exclusion Protocol).
 *
 * Pure functions with no imports, so they can be unit-tested in isolation.
 *
 * What this answers: "may a compliant crawler identified by product token X fetch path P,
 * according to this robots.txt?" — and *which line* decided it, so a report can show the
 * exact directive instead of a bare "blocked".
 *
 * Deliberate simplifications (documented so they are not mistaken for omissions):
 *  - Group selection is an exact, case-insensitive match on the product token, falling back
 *    to the "*" group. Provider-specific fallbacks (e.g. Googlebot-Image → Googlebot) are
 *    NOT applied; those belong in the provider registry, not here.
 *  - Paths are compared as written; percent-encoding is not normalised.
 *  - Unknown fields (crawl-delay, host, …) are ignored.
 */

export interface RobotsRule {
  type: "allow" | "disallow";
  pattern: string;
  /** 1-based line number in the source file. */
  line: number;
}

export interface RobotsGroup {
  agents: { name: string; line: number }[];
  rules: RobotsRule[];
}

export interface ParsedRobots {
  groups: RobotsGroup[];
  sitemaps: string[];
}

export interface RobotsDecision {
  allowed: boolean;
  /** Which group decided: the product token, "*", or null when no group applied. */
  group: string | null;
  /** The winning rule, or null when nothing matched. */
  rule: RobotsRule | null;
  /** Human-readable evidence, suitable for showing in a report. */
  explanation: string;
}

export function parseRobots(text: string): ParsedRobots {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  // True while we are still inside a run of consecutive User-agent lines. A User-agent line
  // that arrives after any rule starts a NEW group (RFC 9309 §2.2.1).
  let collectingAgents = false;

  const lines = text.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const hash = raw.indexOf("#");
    const line = (hash >= 0 ? raw.slice(0, hash) : raw).trim();
    if (!line) continue;

    const colon = line.indexOf(":");
    if (colon < 0) continue;

    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    const lineNo = i + 1;

    if (field === "user-agent") {
      const name = value.split(/[\s/]/)[0].toLowerCase();
      if (!name) continue;
      if (!current || !collectingAgents) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push({ name, line: lineNo });
      collectingAgents = true;
    } else if (field === "allow" || field === "disallow") {
      // A rule before any User-agent line belongs to no group and is ignored.
      if (!current) continue;
      collectingAgents = false;
      current.rules.push({ type: field, pattern: value, line: lineNo });
    } else if (field === "sitemap") {
      if (value) sitemaps.push(value);
    } else {
      collectingAgents = false;
    }
  }

  return { groups, sitemaps };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

/** `*` matches any run of characters; a trailing `$` anchors the end; otherwise prefix match. */
function patternToRegExp(pattern: string): RegExp {
  let p = pattern;
  let anchored = false;
  if (p.endsWith("$")) {
    anchored = true;
    p = p.slice(0, -1);
  }
  const source = p.split("*").map(escapeRegExp).join(".*");
  return new RegExp("^" + source + (anchored ? "$" : ""));
}

/**
 * Decides access for one product token against robots.txt *text* (already fetched, HTTP 2xx).
 * Longest matching pattern wins; on a tie, Allow wins (RFC 9309 §2.2.2).
 */
export function evaluateRobotsText(text: string, token: string, path = "/"): RobotsDecision {
  const parsed = parseRobots(text);
  const want = token.toLowerCase();

  let matched = parsed.groups.filter((g) => g.agents.some((a) => a.name === want));
  let groupLabel: string = token;
  if (matched.length === 0) {
    matched = parsed.groups.filter((g) => g.agents.some((a) => a.name === "*"));
    groupLabel = "*";
  }
  if (matched.length === 0) {
    return {
      allowed: true,
      group: null,
      rule: null,
      explanation: `Allowed: no group applies to ${token}, and the file has no "User-agent: *" group.`,
    };
  }

  const inherited = groupLabel === "*" && want !== "*";
  const where = inherited ? "inherited from User-agent: *" : `under User-agent: ${groupLabel}`;

  let best: RobotsRule | null = null;
  for (const group of matched) {
    for (const rule of group.rules) {
      if (!rule.pattern) continue; // "Disallow:" with an empty value allows everything
      if (!patternToRegExp(rule.pattern).test(path)) continue;
      if (
        !best ||
        rule.pattern.length > best.pattern.length ||
        (rule.pattern.length === best.pattern.length && rule.type === "allow" && best.type === "disallow")
      ) {
        best = rule;
      }
    }
  }

  if (!best) {
    return {
      allowed: true,
      group: groupLabel,
      rule: null,
      explanation: `Allowed: no rule ${where} matches ${path}.`,
    };
  }

  const label = best.type === "allow" ? "Allow" : "Disallow";
  return {
    allowed: best.type === "allow",
    group: groupLabel,
    rule: best,
    explanation: `${label}: ${best.pattern} (line ${best.line}, ${where})`,
  };
}

export type RobotsAccessState = "allowed" | "blocked" | "inconclusive";

export interface RobotsAccess {
  state: RobotsAccessState;
  evidence: string;
  decision: RobotsDecision | null;
}

/**
 * Turns "what happened when we fetched robots.txt" into an access state, following
 * RFC 9309 §2.3.1: a 2xx file is parsed; a 4xx means "no robots.txt" (no restrictions);
 * a 5xx or network failure means we do not know, and we must say so rather than call it "allowed".
 *
 * `status` is whatever the fetcher reported. The current fetcher reports 500 for both real
 * server errors and its own timeouts/network failures, so both land in "inconclusive".
 */
export function evaluateRobotsAccess(
  robots: { status: number; rawText: string | null } | null | undefined,
  token: string,
  path = "/"
): RobotsAccess {
  if (!robots) {
    return { state: "inconclusive", evidence: "robots.txt was not fetched, so access could not be evaluated.", decision: null };
  }

  const { status, rawText } = robots;

  if (status >= 200 && status < 300) {
    if (rawText === null || rawText === undefined) {
      return { state: "inconclusive", evidence: `robots.txt returned HTTP ${status} but its content was not available.`, decision: null };
    }
    const decision = evaluateRobotsText(rawText, token, path);
    return { state: decision.allowed ? "allowed" : "blocked", evidence: decision.explanation, decision };
  }

  if (status === 429) {
    return { state: "inconclusive", evidence: "robots.txt returned HTTP 429 (rate limited), so access could not be evaluated.", decision: null };
  }

  if (status >= 400 && status < 500) {
    return {
      state: "allowed",
      evidence: `No robots.txt (HTTP ${status}). RFC 9309 treats an unavailable file as no restrictions.`,
      decision: null,
    };
  }

  return {
    state: "inconclusive",
    evidence: `robots.txt could not be retrieved reliably (HTTP ${status}, or a network error/timeout). Access is unknown.`,
    decision: null,
  };
}
