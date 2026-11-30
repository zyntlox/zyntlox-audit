import { parseHtmlFacts } from "./htmlFacts";
import { readableText } from "./pageWeight";

/**
 * Page structure facts (roadmap Stage 2, modules 6, 7 and 8). Pure and deterministic: the HTML is
 * parsed by fixed rules and every value is a count or a copied string, never an opinion.
 *
 * Limits: this reads one page's HTML (the rendered DOM when a browser was used, otherwise the HTML
 * the server sent). It cannot tell what is "important" content, and anything shown only after a
 * click or scroll is not seen. Orphan pages, duplicate URL variations and redirecting internal
 * links need a multi-page crawl and are not measured here.
 */

export interface PageStructure {
  title: string | null;
  metaDescription: string | null;
  lang: string | null;
  ogSiteName: string | null;
  ogTitle: string | null;
  /** Combined <meta name="robots"> and <meta name="googlebot"> directives. */
  metaRobots: string | null;
  canonical: { href: string; resolved: string | null; sameAsPage: boolean | null; sameHost: boolean | null } | null;
  /** H1 elements that contain text. An empty <h1></h1> is not counted. */
  h1Count: number;
  /** H1 elements with no text at all. */
  emptyH1Count?: number;
  h1Text: string[];
  headingCount: number;
  emptyHeadings: number;
  /** Times a heading is more than one level deeper than the one before it (for example h2 then h4). */
  headingSkips: number;
  images: { total: number; withAltAttribute: number; emptyAlt: number };
  semantic: { main: boolean; article: boolean; nav: boolean; header: boolean; footer: boolean; section: boolean };
  links: { total: number; internal: number; external: number; genericText: number; emptyText: number };
  aboutLink: string | null;
  contactLink: string | null;
  readableChars: number;
  wordCount: number;
  /** Running text between headings (navigation, footer, aside, lists, tables, forms and pickers left out): the longest stretches, and how many there are. */
  textBlocks: { sectionCount: number; longest: { words: number; heading: string | null }[] };
  /** The first paragraph after the first H1, before the next heading. null when the page has no H1. */
  afterH1: { found: boolean; words: number; text: string } | null;
}

const GENERIC_ANCHORS = new Set(["click here", "here", "read more", "learn more", "more", "link", "this link", "click", "details", "more info", "read on"]);

const stripTags = (s: string) =>
  s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&[a-z]+;|&#\d+;/gi, " ").replace(/\s+/g, " ").trim();

function cleanDoc(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
}

const normalizeUrl = (u: string): string => {
  try {
    const x = new URL(u);
    x.hash = "";
    let path = x.pathname.replace(/\/+$/, "");
    if (path === "") path = "/";
    return `${x.protocol}//${x.host.toLowerCase()}${path}${x.search}`;
  } catch {
    return u;
  }
};

const hostNoWww = (u: string): string | null => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};

export function analyzePageStructure(html: string, pageUrl: string): PageStructure | null {
  if (!html || !html.trim()) return null;
  const facts = parseHtmlFacts(html);
  const doc = cleanDoc(html);

  // Open Graph site name (not part of HtmlFacts).
  let ogSiteName: string | null = null;
  for (const m of doc.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = m[1];
    if (/(?:property|name)\s*=\s*["']og:site_name["']/i.test(attrs)) {
      const c = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
      const v = (c?.[1] ?? c?.[2] ?? "").trim();
      if (v) {
        ogSiteName = v;
        break;
      }
    }
  }

  // Headings in document order.
  const headings = [...doc.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)].map((m) => ({ level: Number(m[1]), text: stripTags(m[2]) }));
  const h1Headings = headings.filter((h) => h.level === 1);
  let skips = 0;
  for (let i = 1; i < headings.length; i++) if (headings[i].level > headings[i - 1].level + 1) skips++;

  // Semantic elements.
  const has = (tag: string) => new RegExp(`<${tag}\\b`, "i").test(doc);

  // Links.
  const pageHost = hostNoWww(pageUrl);
  const links = { total: 0, internal: 0, external: 0, genericText: 0, emptyText: 0 };
  let aboutLink: string | null = null;
  let contactLink: string | null = null;
  for (const m of doc.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = /href\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[1]);
    const h = (href?.[1] ?? href?.[2] ?? "").trim();
    if (!h || h.startsWith("#") || /^(javascript|mailto|tel):/i.test(h)) continue;
    let abs: string | null = null;
    try {
      abs = new URL(h, pageUrl).href;
    } catch {
      continue;
    }
    links.total++;
    const host = hostNoWww(abs);
    const internal = host !== null && host === pageHost;
    if (internal) links.internal++;
    else links.external++;
    const aria = /aria-label\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[1]);
    const imgAlt = /<img\b[^>]*\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[2]);
    const text = (stripTags(m[2]) || aria?.[1] || aria?.[2] || imgAlt?.[1] || imgAlt?.[2] || "").trim();
    if (!text) links.emptyText++;
    else if (GENERIC_ANCHORS.has(text.toLowerCase().replace(/[.:!→>»]+$/g, "").trim())) links.genericText++;
    if (internal) {
      const path = new URL(abs).pathname.toLowerCase();
      if (!aboutLink && (/(^|\/)(about|about-us|company|who-we-are|our-story)(\/|$|\.)/.test(path) || /^(about|about us|our story|who we are)$/i.test(text))) aboutLink = abs;
      if (!contactLink && (/(^|\/)(contact|contact-us|get-in-touch)(\/|$|\.)/.test(path) || /^(contact|contact us|get in touch)$/i.test(text))) contactLink = abs;
    }
  }

  // Canonical.
  let canonical: PageStructure["canonical"] = null;
  if (facts.canonicalHref) {
    let resolved: string | null = null;
    try {
      resolved = new URL(facts.canonicalHref, pageUrl).href;
    } catch {}
    canonical = {
      href: facts.canonicalHref,
      resolved,
      sameAsPage: resolved ? normalizeUrl(resolved) === normalizeUrl(pageUrl) : null,
      sameHost: resolved ? hostNoWww(resolved) === pageHost : null,
    };
  }

  // Text between headings (main content only: nav, footer and aside blocks are dropped).
  // Lists, tables, forms, selects (a country picker, say), buttons and dialogs are already structure, not running prose.
  const body = doc.replace(/<(nav|footer|aside|ul|ol|table|form|select|button|dialog)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const hm = [...body.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)];
  const segments: { words: number; heading: string | null }[] = [];
  const wordsIn = (t: string) => {
    const x = stripTags(t);
    return x ? x.split(/\s+/).length : 0;
  };
  for (let i = 0; i <= hm.length; i++) {
    const from = i === 0 ? 0 : hm[i - 1].index! + hm[i - 1][0].length;
    const to = i < hm.length ? hm[i].index! : body.length;
    const w = wordsIn(body.slice(from, to));
    if (w > 0) segments.push({ words: w, heading: i === 0 ? null : stripTags(hm[i - 1][2]) || null });
  }
  const longest = [...segments].sort((a, b) => b.words - a.words).slice(0, 5);

  // The first paragraph after the first H1.
  let afterH1: PageStructure["afterH1"] = null;
  const h1 = hm.find((m) => m[1] === "1");
  if (h1) {
    const start = h1.index! + h1[0].length;
    const next = hm.find((m) => m.index! > h1.index!);
    const region = body.slice(start, next ? next.index! : body.length);
    const para = /<p\b[^>]*>([\s\S]*?)<\/p\s*>/i.exec(region);
    const ptext = para ? stripTags(para[1]) : "";
    afterH1 = { found: ptext.length > 0, words: ptext ? ptext.split(/\s+/).length : 0, text: ptext.slice(0, 160) };
  }

  const text = readableText(html);
  return {
    title: facts.title,
    metaDescription: facts.metaDescription,
    lang: facts.lang,
    ogSiteName,
    ogTitle: facts.ogTitle,
    metaRobots: facts.robotsMeta,
    canonical,
    h1Count: h1Headings.length > 0 ? h1Headings.filter((h) => h.text).length : facts.h1Count,
    emptyH1Count: h1Headings.filter((h) => !h.text).length,
    h1Text: headings.filter((h) => h.level === 1 && h.text).map((h) => h.text).slice(0, 5),
    headingCount: headings.length,
    emptyHeadings: headings.filter((h) => !h.text).length,
    headingSkips: skips,
    images: {
      total: facts.images.length,
      withAltAttribute: facts.images.filter((i) => i.hasAltAttribute).length,
      emptyAlt: facts.images.filter((i) => i.hasAltAttribute && !(i.alt ?? "").trim()).length,
    },
    semantic: { main: has("main"), article: has("article"), nav: has("nav"), header: has("header"), footer: has("footer"), section: has("section") },
    links,
    aboutLink,
    contactLink,
    readableChars: text.length,
    wordCount: text ? text.split(/\s+/).length : 0,
    textBlocks: { sectionCount: segments.length, longest },
    afterH1,
  };
}
