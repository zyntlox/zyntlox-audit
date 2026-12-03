import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildExtras } from "./extras";
import { ENGINE_EXTRAS_KEYS } from "../engine/zgiEngine";
import type { ForensicData } from "../engine/types";

const HTML = `<html><head><title>T</title></head><body><header><nav><a href="/a">A</a></nav></header><main><h1>Hello</h1><p>${"word ".repeat(80)}</p></main></body></html>`;
const forensic: ForensicData = {
  server: { status: 200, tlsProtocol: "TLS 1.3", headers: {} },
  robots: { status: 200, rawText: "User-agent: *\nAllow: /", sitemapsFound: [] },
  llmsTxt: { status: 200, rawText: "# Site\n- [Docs](/docs)" },
  schemas: [],
};

describe("CLI parity with the website audit", () => {
  it("supplies every measurement the engine accepts (offline, --no-probe)", async () => {
    const x = await buildExtras({ finalUrl: "https://example.com/", html: HTML, forensic, network: false });
    assert.deepEqual(Object.keys(x).sort(), Object.keys(ENGINE_EXTRAS_KEYS).sort());
    for (const k of ["sitemap", "http", "crawl", "llms", "mdNeg", "apiCatalog"] as const) assert.equal(x[k], null, k);
    assert.ok(x.pageWeight && x.structure && x.accessibility && x.contentAccess);
  });

  it("with network on, runs the same checks the website runs (fetch stubbed)", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: string | URL | Request) => {
      const url = String(u);
      if (url.endsWith("/.well-known/api-catalog")) return new Response(null, { status: 404 });
      return new Response(url.endsWith("/docs") ? "ok" : HTML, { status: 200, headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    try {
      const x = await buildExtras({ finalUrl: "https://example.com/", html: HTML, forensic, network: true, maxPages: 2 });
      assert.deepEqual(Object.keys(x).sort(), Object.keys(ENGINE_EXTRAS_KEYS).sort());
      assert.ok(x.llms && x.llms.sample.length === 1, "llms.txt links are sampled");
      assert.ok(x.mdNeg && x.mdNeg.markdown === false, "markdown negotiation was requested");
      assert.ok(x.apiCatalog && x.apiCatalog.httpStatus === 404, "api catalog was requested");
      assert.ok(x.http && x.sitemap === null || x.sitemap !== undefined);
    } finally {
      globalThis.fetch = real;
    }
  });

  it("uses the rendered page and the accessibility tree when a browser supplied them", async () => {
    const x = await buildExtras({ finalUrl: "https://example.com/", html: "<html><body></body></html>", renderedHtml: HTML, axTree: { nodes: [], total: 0, ignored: 0, truncated: false }, forensic, network: false });
    assert.equal(x.pageWeight?.source, "rendered");
    assert.equal(x.servedPageWeight?.source, "served");
    assert.ok(x.accessibility?.tree);
  });
});
