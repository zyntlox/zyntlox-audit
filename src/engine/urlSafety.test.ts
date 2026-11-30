import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkPublicUrl, isPrivateAddress, parseIPv6 } from "./urlSafety";

describe("isPrivateAddress", () => {
  it("blocks private IPv4 and allows public", () => {
    for (const ip of ["127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1"]) assert.equal(isPrivateAddress(ip), true, ip);
    for (const ip of ["8.8.8.8", "93.184.216.34", "172.32.0.1"]) assert.equal(isPrivateAddress(ip), false, ip);
  });

  it("blocks IPv4-mapped IPv6 in the hex form URL parsing produces (previously let through)", () => {
    assert.equal(new URL("http://[::ffff:127.0.0.1]/").hostname, "[::ffff:7f00:1]");
    for (const ip of ["::ffff:7f00:1", "::ffff:a9fe:a9fe", "::ffff:c0a8:101", "::ffff:127.0.0.1", "0:0:0:0:0:ffff:7f00:1"]) assert.equal(isPrivateAddress(ip), true, ip);
    assert.equal(isPrivateAddress("::ffff:808:808"), false);
  });

  it("blocks other IPv6 ranges that reach private space", () => {
    for (const ip of ["::", "::1", "fc00::1", "fd00::1", "fe80::1", "fec0::1", "ff02::1", "64:ff9b::7f00:1", "2002:7f00:1::1", "2001:db8::1"]) assert.equal(isPrivateAddress(ip), true, ip);
    for (const ip of ["2606:4700:4700::1111", "2001:4860:4860::8888"]) assert.equal(isPrivateAddress(ip), false, ip);
  });

  it("parseIPv6 handles compression, dotted tails and junk", () => {
    assert.deepEqual([...parseIPv6("::ffff:1.2.3.4")!].slice(10), [0xff, 0xff, 1, 2, 3, 4]);
    assert.equal(parseIPv6("nope"), null);
  });
});

describe("checkPublicUrl", () => {
  it("refuses every spelling of loopback and metadata, including the mapped IPv6 forms", async () => {
    for (const u of [
      "http://127.0.0.1/", "http://localhost/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://[::ffff:169.254.169.254]/",
      "http://2130706433/", "http://0x7f.1/", "http://169.254.169.254/latest/meta-data/", "file:///etc/passwd", "http://user:pw@example.com/",
    ]) {
      assert.equal((await checkPublicUrl(u)).ok, false, u);
    }
  });
  it("accepts a public IP literal", async () => {
    assert.equal((await checkPublicUrl("http://93.184.216.34/")).ok, true);
  });
});
