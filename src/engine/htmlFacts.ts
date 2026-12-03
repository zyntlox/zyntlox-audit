import type { DomImage, SeoFacts } from "./types";

/**
 * Deterministic extraction of the SEO facts that live in a page's HTML.
 *
 * Why this exists: siteData.ts used to hardcode these values (viewport, canonical and favicon
 * always "present", noindex always "no", H1 count always 1, lang and Open Graph always
 * "missing"), so the SEO checks reported the same thing for every site. Everything here is
 * read from the markup, and anything that cannot be read from markup stays unknown
 * instead of being guessed.
 *
 * Input is expected to be a full document: the scraper sends Chromium's rendered DOM
 * (normalised, quoted attributes); the raw-fetch fallback sends the server's HTML.
 *
 * Known limits (a regex tag scanner, not a full HTML5 parser):
 *  - Hidden elements are not excluded, so an H1 or <img> that CSS hides is still counted.
 *  - <script>, <style>, <noscript>, <template> and comments are removed before scanning.
 *  - Image load state is unknown from markup alone; see toSeoFacts().
 */

export interface HtmlImage {
  src: string;
  alt: string | null;
  hasAltAttribute: boolean;
}

export interface HtmlFacts {
  title: string | null;
  metaDescription: string | null;
  viewportContent: string | null;
  canonicalHref: string | null;
  /** <link rel="alternate" hreflang="..."> annotations, in document order. */
  hreflang: { lang: string; href: string }[];
  /** Combined content of <meta name="robots"> and <meta name="googlebot">, or null if neither exists. */
  robotsMeta: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImage: string | null;
  lang: string | null;
  /** True when the page declares an icon via <link rel="icon">, "shortcut icon" or "apple-touch-icon". */
  faviconDeclared: boolean;
  h1Count: number;
  images: HtmlImage[];
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function stripNonContent(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
}

// A tag's attribute block: quoted values may contain ">" so they are matched as units.
const TAG_SOURCE = `<(meta|link|h1|img|html)\\b((?:"[^"]*"|'[^']*'|[^>"'])*)>`;
const ATTR_SOURCE = `([^\\s"'<>\\/=]+)(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+)))?`;

function parseAttributes(source: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const re = new RegExp(ATTR_SOURCE, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const name = m[1].toLowerCase();
    if (!attrs.has(name)) attrs.set(name, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ""));
  }
  return attrs;
}

export function parseHtmlFacts(html: string): HtmlFacts {
  const doc = stripNonContent(html);

  const titleMatch = doc.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  const titleText = titleMatch ? decodeEntities(titleMatch[1]).replace(/\s+/g, " ").trim() : "";

  const facts: HtmlFacts = {
    title: titleText || null,
    metaDescription: null,
    viewportContent: null,
    canonicalHref: null,
    hreflang: [],
    robotsMeta: null,
    ogTitle: null,
    ogDescription: null,
    ogImage: null,
    lang: null,
    faviconDeclared: false,
    h1Count: 0,
    images: [],
  };

  const robots: string[] = [];
  const re = new RegExp(TAG_SOURCE, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(doc)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = parseAttributes(m[2]);

    if (tag === "html") {
      if (facts.lang === null) facts.lang = attrs.get("lang")?.trim() || null;
    } else if (tag === "h1") {
      facts.h1Count += 1;
    } else if (tag === "img") {
      const src = attrs.get("src") ?? attrs.get("data-src") ?? "";
      const hasAltAttribute = attrs.has("alt");
      facts.images.push({ src, alt: hasAltAttribute ? attrs.get("alt") ?? "" : null, hasAltAttribute });
    } else if (tag === "link") {
      const rel = (attrs.get("rel") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const href = attrs.get("href")?.trim() ?? "";
      if (rel.includes("canonical") && href && facts.canonicalHref === null) facts.canonicalHref = href;
      const hreflang = attrs.get("hreflang")?.trim();
      if (rel.includes("alternate") && hreflang && href) facts.hreflang.push({ lang: hreflang, href });
      if (rel.some((r) => r === "icon" || r.startsWith("apple-touch-icon"))) facts.faviconDeclared = true;
    } else if (tag === "meta") {
      const content = attrs.get("content")?.trim() ?? "";
      for (const key of [attrs.get("name"), attrs.get("property")]) {
        switch (key?.trim().toLowerCase()) {
          case "description":
            if (facts.metaDescription === null && content) facts.metaDescription = content;
            break;
          case "viewport":
            if (facts.viewportContent === null) facts.viewportContent = content;
            break;
          case "robots":
          case "googlebot":
            if (content) robots.push(content);
            break;
          case "og:title":
            if (facts.ogTitle === null && content) facts.ogTitle = content;
            break;
          case "og:description":
            if (facts.ogDescription === null && content) facts.ogDescription = content;
            break;
          case "og:image":
            if (facts.ogImage === null && content) facts.ogImage = content;
            break;
        }
      }
    }
  }

  facts.robotsMeta = robots.length > 0 ? robots.join(", ") : null;
  return facts;
}

/** "noindex" or "none" in a meta robots/googlebot directive list. */
export function hasNoindex(robotsMeta: string | null): boolean {
  if (!robotsMeta) return false;
  return robotsMeta
    .toLowerCase()
    .split(/[\s,;]+/)
    .some((token) => token === "noindex" || token === "none");
}

/**
 * A snippet opt-out in a robots directive list (meta tag content or X-Robots-Tag value): "nosnippet" or
 * "max-snippet:0", unscoped or scoped to googlebot. Directives scoped to other crawlers are ignored.
 * Google documents that these also keep a page's text out of AI Overviews and AI Mode as direct input.
 * Returns the directive found, or null.
 */
export function snippetOptOut(directives: string | null): string | null {
  if (!directives) return null;
  const normalised = directives.toLowerCase().replace(/\s*:\s*/g, ":");
  const m = /(?:^|[\s,;])(?:googlebot:)?(nosnippet|max-snippet:0)(?=$|[\s,;])/.exec(normalised);
  return m ? m[1] : null;
}

/** True when the viewport meta disables pinch-zoom (user-scalable=no/0, or maximum-scale <= 1). */
export function viewportBlocksZoom(viewportContent: string | null): boolean {
  if (!viewportContent) return false;
  for (const part of viewportContent.toLowerCase().split(/[,;]/)) {
    const [key, value] = part.split("=").map((s) => s.trim());
    if (key === "user-scalable" && (value === "no" || value === "0")) return true;
    if (key === "maximum-scale") {
      const n = parseFloat(value);
      if (Number.isFinite(n) && n <= 1) return true;
    }
  }
  return false;
}

// Framework/platform defaults. A product decision, kept short and explicit: these are titles and
// descriptions that a scaffold ships with and that say nothing about the site.
const GENERIC_TITLE = /^(create next app|react app|vite(?: \+ .+)?|untitled(?: document| page)?|document|home|index|new page|my app)$/i;
const GENERIC_DESCRIPTION = /^(generated by create next app|web site created using create-react-app|just another wordpress site)$/i;

/**
 * Maps parsed markup onto the shape seoAudit.ts consumes.
 *
 * `naturalWidth`/`naturalHeight` are -1 ("unknown"): markup cannot tell whether an image loaded.
 * seoAudit only excludes images whose width is exactly 0 (measured as broken), so unknown
 * images are counted, which is the conservative reading.
 */
export function toSeoFacts(
  facts: HtmlFacts,
  opts: { hasHttps: boolean; isVerified: boolean }
): SeoFacts & { canonicalUrl: string | null } {
  const domImages: DomImage[] = facts.images.map((img) => ({
    src: img.src,
    alt: img.alt,
    hasAltAttribute: img.hasAltAttribute,
    naturalWidth: -1,
    naturalHeight: -1,
  }));

  return {
    hasHttps: opts.hasHttps,
    title: facts.title,
    titleLength: facts.title ? facts.title.length : 0,
    titleIsGeneric: facts.title ? GENERIC_TITLE.test(facts.title) : false,
    metaDescription: facts.metaDescription,
    metaDescriptionLength: facts.metaDescription ? facts.metaDescription.length : 0,
    metaDescriptionIsGeneric: facts.metaDescription ? GENERIC_DESCRIPTION.test(facts.metaDescription) : false,
    viewportPresent: facts.viewportContent !== null,
    viewportContent: facts.viewportContent,
    viewportBlocksZoom: viewportBlocksZoom(facts.viewportContent),
    canonicalPresent: facts.canonicalHref !== null,
    canonicalUrl: facts.canonicalHref,
    robotsDirectives: facts.robotsMeta,
    isNoindex: hasNoindex(facts.robotsMeta),
    ogTitle: facts.ogTitle,
    ogDescription: facts.ogDescription,
    ogImage: facts.ogImage,
    langAttribute: facts.lang,
    faviconPresent: facts.faviconDeclared,
    h1Count: facts.h1Count,
    domImages,
    isVerified: opts.isVerified,
  };
}
