/**
 * Accessibility facts for browser agents (ZGI 3.0). Two sources, both deterministic:
 *
 *  1. The accessibility tree the scraper's Chromium built for the page (roles and names). OpenAI says
 *     ChatGPT Atlas uses ARIA to read pages, and Playwright's MCP server gives agents the same kind of
 *     role-and-name snapshot, so this is what those agents "see". Null when the scraper did not return it.
 *  2. A scan of the page's start tags for ARIA mistakes that the tree alone cannot show (the tree drops
 *     ignored nodes, so an aria-hidden control or a broken reference is invisible there).
 *
 * Limits: the tree is the page as first loaded (nothing after a click or scroll); the markup scan reads
 * attributes only, so a click handler added by script instead of an onclick attribute is not seen.
 */

export interface AxNode {
  id: string;
  parent: string | null;
  role: string;
  name: string;
  nameFrom: string | null;
  props: Record<string, string | number | boolean>;
}
export interface AxTree { nodes: AxNode[]; total: number; ignored: number; truncated: boolean }

const MAX_EXAMPLES = 5;
const GENERIC_NAMES = new Set(["click here", "here", "read more", "learn more", "more", "link", "this link", "click", "details", "more info", "read on", "button"]);
const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "ComboBoxSelect", "checkbox", "radio", "switch", "slider", "spinbutton"]);

export interface TreeFacts {
  nodes: number;
  truncated: boolean;
  buttons: { total: number; unnamed: number };
  links: { total: number; unnamed: number };
  fields: { total: number; unnamed: number };
  genericNames: { count: number; examples: string[] };
  /** Links (not buttons) with a generic name. */
  genericLinks: number;
  main: number;
  landmarks: { navigation: number; banner: number; contentinfo: number };
  headings: { total: number; unnamed: number; skips: number };
  duplicateLinkNames: { count: number; examples: string[] };
  dialogs: { total: number; unnamed: number };
}

export interface MarkupFacts {
  ariaHiddenFocusable: { count: number; examples: string[] };
  brokenAriaRefs: { count: number; examples: string[] };
  invalidRoles: { count: number; examples: string[] };
  clickWithoutRole: { count: number; examples: string[] };
}

export interface AccessibilityAnalysis {
  /** Null when the scraper did not return an accessibility tree. */
  tree: TreeFacts | null;
  /** Null when no HTML was available. */
  markup: MarkupFacts | null;
}

const invisible = /[\u200b-\u200f\u2060\ufeff]/g;
const lower = (s: string) => s.replace(invisible, "").toLowerCase().replace(/[.:!→>»]+$/g, "").trim();
const quote = (raw: string) => { const s = raw.replace(invisible, ""); return `"${s.length > 40 ? s.slice(0, 37) + "…" : s}"`; };

export function analyzeTree(tree: AxTree | null | undefined): TreeFacts | null {
  if (!tree || !Array.isArray(tree.nodes)) return null;
  const nodes = tree.nodes;
  const t: TreeFacts = {
    nodes: nodes.length, truncated: !!tree.truncated,
    buttons: { total: 0, unnamed: 0 }, links: { total: 0, unnamed: 0 }, fields: { total: 0, unnamed: 0 },
    genericNames: { count: 0, examples: [] }, genericLinks: 0, main: 0, landmarks: { navigation: 0, banner: 0, contentinfo: 0 },
    headings: { total: 0, unnamed: 0, skips: 0 }, duplicateLinkNames: { count: 0, examples: [] }, dialogs: { total: 0, unnamed: 0 },
  };
  const targetsByName = new Map<string, Set<string>>();
  let prevLevel = 0;
  for (const n of nodes) {
    const named = n.name.replace(invisible, "").trim().length > 0;
    if (n.role === "button") {
      t.buttons.total++; if (!named) t.buttons.unnamed++;
    } else if (n.role === "link") {
      t.links.total++; if (!named) t.links.unnamed++;
      const url = typeof n.props.url === "string" ? n.props.url.replace(/#.*$/, "") : "";
      if (named && url) { const k = lower(n.name); (targetsByName.get(k) ?? targetsByName.set(k, new Set()).get(k)!).add(url); }
    } else if (FIELD_ROLES.has(n.role)) {
      t.fields.total++; if (!named) t.fields.unnamed++;
    } else if (n.role === "main") t.main++;
    else if (n.role === "navigation") t.landmarks.navigation++;
    else if (n.role === "banner") t.landmarks.banner++;
    else if (n.role === "contentinfo") t.landmarks.contentinfo++;
    else if (n.role === "heading") {
      t.headings.total++; if (!named) t.headings.unnamed++;
      const level = Number(n.props.level) || 0;
      if (prevLevel > 0 && level > prevLevel + 1) t.headings.skips++;
      if (level > 0) prevLevel = level;
    } else if (n.role === "dialog" || n.role === "alertdialog") {
      t.dialogs.total++; if (!named) t.dialogs.unnamed++;
    }
    if ((n.role === "button" || n.role === "link") && named && GENERIC_NAMES.has(lower(n.name))) {
      t.genericNames.count++;
      if (n.role === "link") t.genericLinks++;
      if (t.genericNames.examples.length < MAX_EXAMPLES) t.genericNames.examples.push(`${n.role} ${quote(n.name)}`);
    }
  }
  for (const [name, urls] of targetsByName) {
    if (urls.size > 1) {
      t.duplicateLinkNames.count++;
      if (t.duplicateLinkNames.examples.length < MAX_EXAMPLES) t.duplicateLinkNames.examples.push(`${quote(name)} → ${urls.size} different URLs`);
    }
  }
  return t;
}

// ---- markup scan --------------------------------------------------------------------------------

// WAI-ARIA 1.2 roles plus the ARIA 1.3 draft additions, so a newer valid role is not called invalid.
const VALID_ROLES = new Set(("alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox complementary contentinfo " +
  "definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img insertion link list listbox listitem log main marquee math " +
  "menu menubar menuitem menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader " +
  "scrollbar search searchbox separator slider spinbutton status strong subscript superscript switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem " +
  "comment mark suggestion").split(" "));
const NATIVE_INTERACTIVE = new Set(["a", "button", "input", "select", "textarea", "summary", "details", "option", "label", "area", "video", "audio"]);

const TAG_RE = /<([a-zA-Z][a-zA-Z0-9-]*)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const ATTR_RE = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function attrsOf(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of raw.matchAll(ATTR_RE)) {
    const k = m[1].toLowerCase();
    if (!(k in out)) out[k] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return out;
}

const isFocusable = (tag: string, a: Record<string, string>): boolean => {
  if ("disabled" in a) return false;
  if ("tabindex" in a) { const n = parseInt(a.tabindex, 10); return Number.isFinite(n) && n >= 0; }
  if (tag === "a" || tag === "area") return "href" in a;
  if (tag === "input") return (a.type ?? "").toLowerCase() !== "hidden";
  return tag === "button" || tag === "select" || tag === "textarea" || tag === "summary";
};

export function analyzeMarkup(html: string | null | undefined): MarkupFacts | null {
  if (!html || !html.trim()) return null;
  const doc = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "");
  const f: MarkupFacts = {
    ariaHiddenFocusable: { count: 0, examples: [] }, brokenAriaRefs: { count: 0, examples: [] },
    invalidRoles: { count: 0, examples: [] }, clickWithoutRole: { count: 0, examples: [] },
  };
  const add = (b: { count: number; examples: string[] }, example: string) => { b.count++; if (b.examples.length < MAX_EXAMPLES) b.examples.push(example); };
  const ids = new Set<string>();
  const refs: { tag: string; attr: string; id: string }[] = [];
  for (const m of doc.matchAll(TAG_RE)) {
    const tag = m[1].toLowerCase();
    const a = attrsOf(m[2]);
    if (a.id) ids.add(a.id);
    for (const attr of ["aria-labelledby", "aria-describedby"]) {
      if (a[attr]) for (const id of a[attr].split(/\s+/).filter(Boolean)) refs.push({ tag, attr, id });
    }
    if ((a["aria-hidden"] ?? "").toLowerCase() === "true" && isFocusable(tag, a)) add(f.ariaHiddenFocusable, `<${tag}>`);
    if (a.role !== undefined) {
      const tokens = a.role.toLowerCase().split(/\s+/).filter(Boolean);
      const ok = tokens.some((r) => VALID_ROLES.has(r) || r.startsWith("doc-") || r.startsWith("graphics-"));
      if (!ok) add(f.invalidRoles, `<${tag} role="${a.role.slice(0, 30)}">`);
    }
    if ("onclick" in a && a.role === undefined && !NATIVE_INTERACTIVE.has(tag)) add(f.clickWithoutRole, `<${tag} onclick>`);
  }
  for (const r of refs) if (!ids.has(r.id)) add(f.brokenAriaRefs, `<${r.tag}> ${r.attr}="${r.id.slice(0, 30)}"`);
  return f;
}

export function analyzeAccessibility(tree: AxTree | null | undefined, html: string | null | undefined): AccessibilityAnalysis | null {
  const t = analyzeTree(tree);
  const m = analyzeMarkup(html);
  return t || m ? { tree: t, markup: m } : null;
}
