import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { directiveProblems, headerValueForGoogle, parseRobotsDirectives, restrictions, validDirectiveDate } from "./robotsMeta";

describe("parseRobotsDirectives", () => {
  it("splits directives and keeps values", () => {
    const p = parseRobotsDirectives("noindex, max-snippet:50, max-image-preview:large");
    assert.deepEqual(p.directives, [{ name: "noindex", value: null }, { name: "max-snippet", value: "50" }, { name: "max-image-preview", value: "large" }]);
  });
  it("keeps a date that contains commas whole (RFC 850)", () => {
    const p = parseRobotsDirectives("noindex, unavailable_after: Monday, 01-Jan-27 15:00:00 PST, nosnippet");
    assert.equal(p.unavailableAfter, "Monday, 01-Jan-27 15:00:00 PST");
    assert.deepEqual(p.directives.map((d) => d.name).sort(), ["noindex", "nosnippet", "unavailable_after"]);
  });
});

describe("directiveProblems", () => {
  it("classifies unknown, ignored, unlisted and bad values", () => {
    const pr = (v: string) => directiveProblems(parseRobotsDirectives(v));
    assert.deepEqual(pr("noindex, nofollow, max-snippet:-1"), { unknown: [], ignored: [], unlisted: [], badValue: [] });
    assert.deepEqual(pr("noarchive, nocache").ignored, ["noarchive", "nocache"]);
    assert.deepEqual(pr("index, follow").unlisted, ["index", "follow"]);
    assert.deepEqual(pr("noindx, max-snippet:abc, max-image-preview:huge, noindex:yes").unknown, ["noindx"]);
    assert.deepEqual(pr("max-snippet:abc, max-image-preview:huge, noindex:yes, max-video-preview:-5").badValue, ["max-snippet:abc", "max-image-preview:huge", "noindex:yes", "max-video-preview:-5"]);
  });
});

describe("validDirectiveDate", () => {
  it("accepts RFC 822, RFC 850 and ISO 8601, rejects the rest", () => {
    for (const ok of ["2027-01-01", "2027-01-01T15:00:00+05:00", "2027-01-01 15:00", "Fri, 01 Jan 2027 15:00:00 GMT", "Friday, 01-Jan-27 15:00:00 GMT"]) assert.equal(validDirectiveDate(ok), true, ok);
    for (const bad of ["", "soon", "next friday", "2027-13-45"]) assert.equal(validDirectiveDate(bad), false, bad);
  });
});

describe("restrictions and headers", () => {
  it("none means noindex and nofollow; max-snippet:0 means nosnippet", () => {
    assert.deepEqual([...restrictions(parseRobotsDirectives("none"))].sort(), ["nofollow", "noindex"]);
    assert.deepEqual([...restrictions(parseRobotsDirectives("max-snippet:0"))], ["nosnippet"]);
    assert.deepEqual([...restrictions(parseRobotsDirectives("all"))], []);
  });
  it("keeps unscoped and googlebot parts of an X-Robots-Tag, drops other bots", () => {
    assert.equal(headerValueForGoogle("googlebot: noindex, otherbot: nofollow"), "noindex");
    assert.equal(headerValueForGoogle("noindex, nofollow"), "noindex, nofollow");
    assert.equal(headerValueForGoogle(null), "");
  });
});
