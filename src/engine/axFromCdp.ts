import type { AxNode, AxTree } from "./accessibilityAnalysis";

/**
 * Turns the raw Chromium accessibility tree (CDP Accessibility.getFullAXTree) into the compact list the
 * audit reads. Same rules as the hosted scraper's compactAxTree, so a tree from a local browser and a
 * tree from the scraper are comparable. Pure: no browser needed to test.
 */
export const AX_MAX_NODES = 4000;
const MAX_NAME = 160;
// Text fragments only repeat what their parent already carries as its name.
const SKIP_ROLES = new Set(["InlineTextBox", "StaticText", "LineBreak"]);
const KEEP_PROPS = new Set(["focusable", "disabled", "required", "expanded", "level", "checked", "selected", "invalid", "haspopup", "modal", "multiselectable", "readonly", "hidden", "url"]);

type RawValue = { value?: unknown } | undefined;
const textOf = (v: RawValue): string => (v && v.value !== undefined && v.value !== null ? String(v.value).replace(/\s+/g, " ").trim() : "");

interface RawNode {
  nodeId?: unknown;
  parentId?: unknown;
  ignored?: boolean;
  role?: RawValue;
  name?: { value?: unknown; sources?: { type?: string; value?: { value?: unknown } }[] };
  properties?: { name?: string; value?: { value?: unknown } }[];
}

export function compactAxTree(rawNodes: unknown): AxTree {
  const nodes: RawNode[] = Array.isArray(rawNodes) ? (rawNodes as RawNode[]) : [];
  const out: AxNode[] = [];
  let ignored = 0;
  let truncated = false;
  for (const n of nodes) {
    if (!n || typeof n !== "object") continue;
    if (n.ignored) { ignored++; continue; }
    if (SKIP_ROLES.has(textOf(n.role))) continue;
    if (out.length >= AX_MAX_NODES) { truncated = true; continue; }
    const props: Record<string, string | number | boolean> = {};
    for (const p of Array.isArray(n.properties) ? n.properties : []) {
      if (!p || !p.name || !KEEP_PROPS.has(p.name)) continue;
      const val = p.value ? p.value.value : undefined;
      if (val === undefined || val === null || val === false || val === "false") continue;
      props[p.name] = typeof val === "string" ? val.slice(0, 200) : (val as number | boolean);
    }
    out.push({
      id: String(n.nodeId),
      parent: n.parentId === undefined ? null : String(n.parentId),
      role: textOf(n.role) || "unknown",
      name: textOf(n.name).slice(0, MAX_NAME),
      nameFrom: n.name && Array.isArray(n.name.sources) ? (n.name.sources.find((s) => s && s.value && s.value.value)?.type ?? null) : null,
      props,
    });
  }
  return { nodes: out, total: nodes.length, ignored, truncated };
}
