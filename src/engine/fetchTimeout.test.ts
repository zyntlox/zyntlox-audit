import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { LOCAL_TIMEOUT_MS, requestTimeoutMs, useLocalTimeouts } from "./fetchTimeout";

describe("fetchTimeout", () => {
  afterEach(() => useLocalTimeouts(false));

  it("keeps the website's short limits by default", () => {
    assert.equal(requestTimeoutMs(6000), 6000);
    assert.equal(requestTimeoutMs(500), 500);
  });

  it("raises every limit to the local ceiling for the CLI, never lowers one", () => {
    useLocalTimeouts();
    assert.equal(requestTimeoutMs(6000), LOCAL_TIMEOUT_MS);
    assert.equal(requestTimeoutMs(300_000), 300_000);
  });

  it("can be switched off again", () => {
    useLocalTimeouts();
    useLocalTimeouts(false);
    assert.equal(requestTimeoutMs(8000), 8000);
  });
});
