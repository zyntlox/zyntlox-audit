import { readableText } from "./pageWeight";

/**
 * Content accessibility (roadmap Stage 2, module 4): is the page's content present in the HTML the
 * server sends, or does it only appear after scripts run? Both versions are measured with the same
 * rules and compared. The comparison is a measurement; what it means for a given AI crawler is not
 * documented by the providers, so the test built on it is informational and worded as a
 * possibility. A JavaScript-rendered site is NOT assumed to be inaccessible.
 */

export interface ContentAccess {
  /** Readable characters in the HTML as the server sent it. null when the served HTML was not available. */
  servedTextChars: number | null;
  /** Readable characters after the browser ran scripts. null when no browser rendering was available. */
  renderedTextChars: number | null;
  /** servedTextChars / renderedTextChars, 0..1 (capped at 1); null when either side is missing. */
  servedShare: number | null;
  /** An empty app-shell container or an "enable JavaScript" notice was found in the served HTML. */
  shellMarker: string | null;
  /** Readable characters inside <noscript> fallbacks of the served HTML. */
  noscriptChars: number;
}

const SHELL_PATTERNS: [RegExp, string][] = [
  [/<div[^>]+id=["'](root|app|__next|__nuxt|___gatsby)["'][^>]*>\s*<\/div>/i, "an empty app container (<div id=\"$1\"></div>)"],
  [/you need to enable javascript|please enable javascript|requires javascript|javascript is required/i, "an \"enable JavaScript\" notice"],
];

export function analyzeContentAccess(input: { servedHtml: string | null; renderedHtml: string | null }): ContentAccess | null {
  const { servedHtml, renderedHtml } = input;
  if (!servedHtml && !renderedHtml) return null;
  const served = servedHtml ? readableText(servedHtml).length : null;
  const rendered = renderedHtml ? readableText(renderedHtml).length : null;
  let shellMarker: string | null = null;
  let noscriptChars = 0;
  if (servedHtml) {
    for (const [re, label] of SHELL_PATTERNS) {
      const m = re.exec(servedHtml);
      if (m) {
        shellMarker = label.replace("$1", m[1] ?? "");
        break;
      }
    }
    for (const m of servedHtml.matchAll(/<noscript\b[^>]*>([\s\S]*?)<\/noscript\s*>/gi)) noscriptChars += readableText(m[1]).length;
  }
  return {
    servedTextChars: served,
    renderedTextChars: rendered,
    servedShare: served !== null && rendered !== null && rendered > 0 ? Math.min(1, served / rendered) : null,
    shellMarker,
    noscriptChars,
  };
}
