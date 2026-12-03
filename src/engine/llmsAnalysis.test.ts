import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractLlmsLinks, analyzeLlmsLinks, checkMarkdownNegotiation } from "./llmsAnalysis";

const ORIGIN = "https://example.com";
const allow = async () => true;

describe("extractLlmsLinks", () => {
  it("reads markdown links, bare URLs and relative links, dedupes and drops anchors/mailto", () => {
    const text = `# Site\n> About\n- [Docs](https://example.com/docs): guide\n- [Docs again](https://example.com/docs#top)\n- [Rel](/a.md)\n- [Mail](mailto:a@b.c)\n- [Anchor](#x)\nSee https://other.org/page.\n[Titled](https://example.com/t "Title")`;
    assert.deepEqual(extractLlmsLinks(text, ORIGIN), [
      "https://example.com/docs", "https://example.com/a.md", "https://example.com/t", "https://other.org/page",
    ]);
  });
  it("returns nothing for text without links", () => assert.deepEqual(extractLlmsLinks("# Hello", ORIGIN), []));
});

describe("analyzeLlmsLinks", () => {
  it("samples on-site links only and classifies statuses; 403 is unclear, 404 is broken", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (u: string) => {
      seen.push(u);
      const s = u.endsWith("/gone") ? 404 : u.endsWith("/blocked") ? 403 : u.endsWith("/moved") ? 301 : 200;
      return new Response(null, { status: s, headers: s === 301 ? { location: "/new" } : {} });
    }) as unknown as typeof fetch;
    const text = "[a](/ok) [b](/gone) [c](/blocked) [d](/moved) [e](https://other.org/x)";
    const r = (await analyzeLlmsLinks(ORIGIN, text, { fetchImpl, allowUrl: allow }))!;
    assert.equal(r.linkCount, 5);
    assert.equal(r.offHostCount, 1);
    assert.equal(seen.some((u) => u.includes("other.org")), false);
    const by = Object.fromEntries(r.sample.map((s) => [new URL(s.url).pathname, s.status]));
    assert.deepEqual(by, { "/ok": "ok", "/gone": "broken", "/blocked": "unclear", "/moved": "redirected" });
  });
  it("caps the sample at 10", async () => {
    const text = Array.from({ length: 40 }, (_, i) => `[p${i}](/p${i})`).join(" ");
    const fetchImpl = (async () => new Response(null, { status: 200 })) as unknown as typeof fetch;
    const r = (await analyzeLlmsLinks(ORIGIN, text, { fetchImpl, allowUrl: allow }))!;
    assert.equal(r.sample.length, 10);
  });
  it("returns null without text", async () => assert.equal(await analyzeLlmsLinks(ORIGIN, null), null));
});

describe("checkMarkdownNegotiation", () => {
  const mk = (status: number, headers: Record<string, string>) => (async (_u: string, init?: RequestInit) => {
    assert.equal((init!.headers as Record<string, string>).Accept, "text/markdown");
    return new Response(null, { status, headers });
  }) as unknown as typeof fetch;
  it("detects text/markdown with Vary: Accept", async () => {
    const r = (await checkMarkdownNegotiation(ORIGIN, { fetchImpl: mk(200, { "content-type": "text/markdown; charset=utf-8", vary: "Accept-Encoding, Accept" }), allowUrl: allow }))!;
    assert.equal(r.markdown, true);
    assert.equal(r.varyAccept, true);
  });
  it("flags Markdown without Vary: Accept", async () => {
    const r = (await checkMarkdownNegotiation(ORIGIN, { fetchImpl: mk(200, { "content-type": "text/markdown" }), allowUrl: allow }))!;
    assert.equal(r.varyAccept, false);
  });
  it("reports html as not markdown", async () => {
    const r = (await checkMarkdownNegotiation(ORIGIN, { fetchImpl: mk(200, { "content-type": "text/html" }), allowUrl: allow }))!;
    assert.equal(r.markdown, false);
    assert.equal(r.varyAccept, null);
  });
  it("returns null when the URL is not allowed or the request throws", async () => {
    assert.equal(await checkMarkdownNegotiation(ORIGIN, { fetchImpl: mk(200, {}), allowUrl: async () => false }), null);
    assert.equal(await checkMarkdownNegotiation(ORIGIN, { fetchImpl: (async () => { throw new Error("x"); }) as unknown as typeof fetch, allowUrl: allow }), null);
  });
});

import { checkApiCatalog } from "./llmsAnalysis";
describe("checkApiCatalog", () => {
  const mk = (status: number, headers: Record<string, string>) => (async () => new Response(null, { status, headers })) as unknown as typeof fetch;
  it("recognises application/linkset+json", async () => {
    const r = (await checkApiCatalog("https://example.com", { fetchImpl: mk(200, { "content-type": "application/linkset+json; profile=\"https://www.rfc-editor.org/info/rfc9727\"" }), allowUrl: async () => true }))!;
    assert.equal(r.linkset, true);
  });
  it("reports 404 and other media types as not a linkset", async () => {
    assert.equal((await checkApiCatalog("https://example.com", { fetchImpl: mk(404, {}), allowUrl: async () => true }))!.linkset, false);
    assert.equal((await checkApiCatalog("https://example.com", { fetchImpl: mk(200, { "content-type": "text/html" }), allowUrl: async () => true }))!.linkset, false);
  });
  it("returns null when not allowed", async () => assert.equal(await checkApiCatalog("https://example.com", { fetchImpl: mk(200, {}), allowUrl: async () => false }), null));
});
