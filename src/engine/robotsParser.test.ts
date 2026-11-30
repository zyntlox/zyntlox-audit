import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateRobotsAccess, evaluateRobotsText, parseRobots } from "./robotsParser";

const allowed = (txt: string, token: string, path = "/") => evaluateRobotsText(txt, token, path).allowed;

describe("evaluateRobotsText — the five cases the old regex got wrong or right", () => {
  it("A. grouped user-agents share one rule set", () => {
    const txt = "User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /\n";
    assert.equal(allowed(txt, "GPTBot"), false);
    assert.equal(allowed(txt, "ClaudeBot"), false);
    assert.equal(allowed(txt, "PerplexityBot"), true); // no group, no wildcard
  });

  it("B. a specific group overrides the wildcard group", () => {
    const txt = "User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nDisallow: /admin\n";
    assert.equal(allowed(txt, "GPTBot", "/"), true);
    assert.equal(allowed(txt, "GPTBot", "/admin/x"), false);
    assert.equal(allowed(txt, "ClaudeBot", "/"), false); // falls back to *
  });

  it("C. a longer token is not a prefix match (Googlebot-Image != Googlebot)", () => {
    const txt = "User-agent: Googlebot-Image\nDisallow: /\n";
    assert.equal(allowed(txt, "Googlebot"), true);
    assert.equal(allowed(txt, "Googlebot-Image"), false);
  });

  it("E. the plain case still works, and reports the exact line", () => {
    const d = evaluateRobotsText("User-agent: GPTBot\nDisallow: /\n", "GPTBot");
    assert.equal(d.allowed, false);
    assert.equal(d.rule?.line, 2);
    assert.match(d.explanation, /Disallow: \/ \(line 2, under User-agent: GPTBot\)/);
  });
});

describe("evaluateRobotsText — RFC 9309 matching rules", () => {
  it("longest match wins", () => {
    const txt = "User-agent: *\nDisallow: /private\nAllow: /private/public\n";
    assert.equal(allowed(txt, "GPTBot", "/private/secret"), false);
    assert.equal(allowed(txt, "GPTBot", "/private/public/page"), true);
  });

  it("Allow wins a tie", () => {
    const txt = "User-agent: *\nDisallow: /page\nAllow: /page\n";
    assert.equal(allowed(txt, "GPTBot", "/page"), true);
  });

  it("empty Disallow allows everything", () => {
    assert.equal(allowed("User-agent: *\nDisallow:\n", "GPTBot"), true);
  });

  it("* wildcard and $ anchor", () => {
    const txt = "User-agent: *\nDisallow: /*.pdf$\n";
    assert.equal(allowed(txt, "GPTBot", "/files/a.pdf"), false);
    assert.equal(allowed(txt, "GPTBot", "/files/a.pdf?x=1"), true);
    assert.equal(allowed(txt, "GPTBot", "/files/a.html"), true);
  });

  it("agent names are case-insensitive; field names too", () => {
    assert.equal(allowed("USER-AGENT: gptbot\nDISALLOW: /\n", "GPTBot"), false);
  });

  it("multiple groups for the same agent are combined", () => {
    const txt = "User-agent: GPTBot\nDisallow: /a\n\nUser-agent: GPTBot\nDisallow: /b\n";
    assert.equal(allowed(txt, "GPTBot", "/a"), false);
    assert.equal(allowed(txt, "GPTBot", "/b"), false);
    assert.equal(allowed(txt, "GPTBot", "/c"), true);
  });

  it("tolerates BOM, CRLF, comments and blank lines", () => {
    const txt = "﻿# hello\r\nUser-agent: GPTBot # the bot\r\n\r\nDisallow: / # all\r\n";
    assert.equal(allowed(txt, "GPTBot"), false);
  });

  it("ignores rules that appear before any User-agent line", () => {
    assert.equal(allowed("Disallow: /\nUser-agent: GPTBot\nAllow: /\n", "GPTBot"), true);
    assert.equal(allowed("Disallow: /\n", "GPTBot"), true);
  });

  it("an empty file allows everything", () => {
    assert.equal(allowed("", "GPTBot"), true);
  });

  it("inherited rules say so in the evidence", () => {
    const d = evaluateRobotsText("User-agent: *\nDisallow: /\n", "GPTBot");
    assert.match(d.explanation, /inherited from User-agent: \*/);
  });
});

describe("parseRobots", () => {
  it("collects sitemaps without breaking groups", () => {
    const p = parseRobots("User-agent: A\nSitemap: https://x.test/s.xml\nUser-agent: B\nDisallow: /\n");
    assert.deepEqual(p.sitemaps, ["https://x.test/s.xml"]);
    assert.equal(p.groups.length, 1);
    assert.deepEqual(p.groups[0].agents.map((a) => a.name), ["a", "b"]);
  });

  it("a User-agent line after a rule starts a new group", () => {
    const p = parseRobots("User-agent: A\nDisallow: /\nUser-agent: B\nAllow: /\n");
    assert.equal(p.groups.length, 2);
  });
});

describe("evaluateRobotsAccess — the fetch outcome matters", () => {
  it("D. a failed fetch is inconclusive, NOT allowed", () => {
    assert.equal(evaluateRobotsAccess({ status: 500, rawText: null }, "GPTBot").state, "inconclusive");
    assert.equal(evaluateRobotsAccess({ status: 503, rawText: null }, "GPTBot").state, "inconclusive");
    assert.equal(evaluateRobotsAccess({ status: 429, rawText: null }, "GPTBot").state, "inconclusive");
    assert.equal(evaluateRobotsAccess(null, "GPTBot").state, "inconclusive");
    assert.equal(evaluateRobotsAccess(undefined, "GPTBot").state, "inconclusive");
  });

  it("HTTP 200 with no content is inconclusive (it cannot really happen, so it signals a fallback)", () => {
    assert.equal(evaluateRobotsAccess({ status: 200, rawText: null }, "GPTBot").state, "inconclusive");
  });

  it("a genuinely missing robots.txt (404) means no restrictions", () => {
    const r = evaluateRobotsAccess({ status: 404, rawText: null }, "GPTBot");
    assert.equal(r.state, "allowed");
    assert.match(r.evidence, /HTTP 404/);
  });

  it("HTTP 200 with an empty file is allowed", () => {
    assert.equal(evaluateRobotsAccess({ status: 200, rawText: "" }, "GPTBot").state, "allowed");
  });

  it("HTTP 200 with a blocking file is blocked and carries the evidence", () => {
    const r = evaluateRobotsAccess({ status: 200, rawText: "User-agent: GPTBot\nDisallow: /\n" }, "GPTBot");
    assert.equal(r.state, "blocked");
    assert.match(r.evidence, /line 2/);
  });
});
