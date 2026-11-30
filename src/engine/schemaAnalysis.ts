/**
 * Structured data facts (roadmap Stage 2, modules 5 and 8). Pure and deterministic: JSON-LD blocks
 * already parsed by the collector are walked (including @graph) and counted. Nothing here says
 * that structured data causes AI citations or rankings; it reports what the page declares.
 *
 * Limits: only JSON-LD is read (not Microdata or RDFa), and only the page it was found on.
 * "Required properties" follow Google's published Organization guidance, which names recommended
 * properties rather than required ones, so missing ones are reported as partial, not as errors.
 */

export interface OrgEntity {
  name: string | null;
  url: string | null;
  logo: string | null;
  id: string | null;
  sameAsCount: number;
}

export interface ArticleEntity {
  type: string;
  headline: string | null;
  /** One entry per declared author (a plain string counts as a name only). */
  authors: { name: string | null; url: string | null; sameAsCount: number }[];
}

export interface SchemaAnalysis {
  /** Parsed JSON-LD blocks (invalid ones included). */
  blocks: number;
  /** Blocks that could not be parsed as JSON. */
  invalidBlocks: number;
  /** Every @type found, with counts, most common first. */
  types: { type: string; count: number }[];
  organizations: OrgEntity[];
  hasWebSite: boolean;
  /** Article-like entities (Article, BlogPosting, NewsArticle, TechArticle) and their declared authors. */
  articles: ArticleEntity[];
  /** Distinct Organization entities (different name or @id) found on the page. */
  distinctOrganizations: number;
}

const ORG_TYPES = new Set(["Organization", "Corporation", "LocalBusiness", "NGO", "OnlineStore", "Store", "EducationalOrganization", "GovernmentOrganization", "MedicalOrganization", "ProfessionalService"]);

const ARTICLE_TYPES = new Set(["Article", "BlogPosting", "NewsArticle", "TechArticle", "ScholarlyArticle", "Report"]);

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const str = (v: unknown): string | null => {
  if (typeof v === "string") return v.trim() || null;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return str(o.url) ?? str(o["@id"]) ?? str(o.contentUrl);
  }
  return null;
};

function walk(node: unknown, visit: (n: Record<string, unknown>) => void, depth = 0): void {
  if (depth > 8 || node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach((n) => walk(n, visit, depth + 1));
    return;
  }
  const o = node as Record<string, unknown>;
  visit(o);
  for (const key of ["@graph", "mainEntity", "publisher", "author", "provider", "itemListElement"]) if (o[key]) walk(o[key], visit, depth + 1);
}

export function analyzeSchemas(schemas: unknown[] | null | undefined): SchemaAnalysis | null {
  if (!schemas) return null;
  const counts = new Map<string, number>();
  const orgs: OrgEntity[] = [];
  let invalid = 0;
  let hasWebSite = false;
  const articleNodes: { type: string; node: Record<string, unknown> }[] = [];
  const personsById = new Map<string, Record<string, unknown>>();

  for (const block of schemas) {
    if (block && typeof block === "object" && !Array.isArray(block) && "error" in (block as object) && !("@type" in (block as object)) && !("@graph" in (block as object))) {
      invalid++;
      continue;
    }
    walk(block, (n) => {
      const types = asArray(n["@type"]).filter((t): t is string => typeof t === "string");
      for (const t of types) counts.set(t, (counts.get(t) ?? 0) + 1);
      if (types.includes("WebSite")) hasWebSite = true;
      const articleType = types.find((t) => ARTICLE_TYPES.has(t));
      if (articleType) articleNodes.push({ type: articleType, node: n });
      if (types.includes("Person") && typeof n["@id"] === "string") personsById.set(n["@id"], n);
      if (types.some((t) => ORG_TYPES.has(t))) {
        orgs.push({ name: str(n.name), url: str(n.url), logo: str(n.logo), id: str(n["@id"]), sameAsCount: asArray(n.sameAs).filter((x) => typeof x === "string" && x).length });
      }
    });
  }

  // Authors: a plain name, an inline Person, or a reference ({"@id": ...}) to a Person elsewhere in the page's data.
  const articles: ArticleEntity[] = articleNodes.map(({ type, node }) => ({
    type,
    headline: str(node.headline),
    authors: asArray(node.author).map((a) => {
      if (typeof a === "string") return { name: a.trim() || null, url: null, sameAsCount: 0 };
      if (!a || typeof a !== "object") return { name: null, url: null, sameAsCount: 0 };
      let o = a as Record<string, unknown>;
      const ref = typeof o["@id"] === "string" ? personsById.get(o["@id"]) : undefined;
      if (ref && !o.name) o = { ...ref, ...o };
      const name = typeof o.name === "string" ? o.name.trim() || null : null;
      const url = typeof o.url === "string" ? o.url.trim() || null : null;
      return { name, url, sameAsCount: asArray(o.sameAs).filter((x) => typeof x === "string" && x).length };
    }),
  }));

  // Distinct organizations: same @id, or (without an id) the same name, are one entity.
  const keys = new Set(orgs.map((o) => (o.id ?? o.name ?? "").toLowerCase()).filter(Boolean));
  return {
    blocks: schemas.length,
    invalidBlocks: invalid,
    types: [...counts.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
    organizations: orgs,
    hasWebSite,
    articles,
    distinctOrganizations: keys.size,
  };
}
