/**
 * Page weight for AI (roadmap Stage 2, content extractability). Deterministic: the HTML is split
 * into parts by fixed rules and each part is measured. The token figure is an ESTIMATE of
 * characters / 4, a widely used rule of thumb for English text. Real tokenizers differ by model and
 * language (non-Latin scripts and markup usually cost more tokens per character), so the figure
 * is for comparing parts of one page, not an exact bill.
 *
 * This is informational. No AI provider documents a size limit or a threshold for it, and many AI
 * tools clean the HTML into text before the model sees it, so the HTML figure is NOT "tokens the AI
 * spends"; it is the cost of an agent that reads the raw page.
 */

export const CHARS_PER_TOKEN = 4;
/** An illustrative context-window size. Real windows differ by model. */
export const REFERENCE_WINDOW_TOKENS = 128_000;

export type WeightPartKey = "text" | "markup" | "scripts" | "styles" | "svg" | "json_ld" | "comments";

export interface WeightPart {
  key: WeightPartKey;
  label: string;
  chars: number;
  tokens: number;
  /** Share of all HTML characters, 0..1. */
  share: number;
}

export interface PageWeight {
  /** "rendered": the DOM after the browser ran scripts. "served": the HTML the server sent. */
  source: "rendered" | "served";
  htmlBytes: number;
  htmlChars: number;
  htmlTokens: number;
  textChars: number;
  textTokens: number;
  /** Readable text as a share of all HTML characters, 0..1. */
  textShare: number;
  /** HTML tokens as a share of REFERENCE_WINDOW_TOKENS. */
  windowShare: number;
  parts: WeightPart[];
}

export const estimateTokens = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN);

const LABELS: Record<WeightPartKey, string> = {
  text: "Readable text",
  markup: "HTML tags and whitespace",
  scripts: "Inline scripts",
  styles: "Inline styles",
  svg: "Inline SVG graphics",
  json_ld: "JSON-LD structured data",
  comments: "HTML comments",
};

/** Visible-ish text: tags, entities and runs of whitespace removed. */
function visibleText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&[a-z]+;|&#\d+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The text a reader would see in this HTML: comments, scripts, styles, SVG and noscript fallbacks removed. */
export function readableText(html: string): string {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|svg|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  return visibleText(stripped);
}

export function analyzePageWeight(html: string, source: PageWeight["source"]): PageWeight | null {
  if (!html || !html.trim()) return null;
  const total = html.length;
  const take = (re: RegExp, s: string): { rest: string; chars: number } => {
    let chars = 0;
    const rest = s.replace(re, (m) => {
      chars += m.length;
      return " ";
    });
    return { rest, chars };
  };

  let rest = html;
  const comments = take(/<!--[\s\S]*?-->/g, rest);
  rest = comments.rest;
  const jsonLd = take(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>[\s\S]*?<\/script\s*>/gi, rest);
  rest = jsonLd.rest;
  const scripts = take(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, rest);
  rest = scripts.rest;
  const styles = take(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, rest);
  rest = styles.rest;
  const svg = take(/<svg\b[^>]*>[\s\S]*?<\/svg\s*>/gi, rest);
  rest = svg.rest;

  const text = visibleText(rest);
  const textChars = text.length;
  const accounted = comments.chars + jsonLd.chars + scripts.chars + styles.chars + svg.chars + textChars;
  const markupChars = Math.max(0, total - accounted);

  const raw: [WeightPartKey, number][] = [
    ["text", textChars],
    ["markup", markupChars],
    ["scripts", scripts.chars],
    ["styles", styles.chars],
    ["svg", svg.chars],
    ["json_ld", jsonLd.chars],
    ["comments", comments.chars],
  ];
  const parts: WeightPart[] = raw
    .map(([key, chars]) => ({ key, label: LABELS[key], chars, tokens: estimateTokens(chars), share: chars / total }))
    .sort((a, b) => b.chars - a.chars);

  const htmlTokens = estimateTokens(total);
  return {
    source,
    htmlBytes: Buffer.byteLength(html, "utf8"),
    htmlChars: total,
    htmlTokens,
    textChars,
    textTokens: estimateTokens(textChars),
    textShare: textChars / total,
    windowShare: htmlTokens / REFERENCE_WINDOW_TOKENS,
    parts,
  };
}

export const formatTokens = (n: number): string => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n.toLocaleString("en-US"));
