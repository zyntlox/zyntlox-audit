import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

// The --json output is larger than a pipe buffer (64 KiB). Through a shell pipe (`... | other-program`) it used to
// stop at exactly 64 KiB because the process exited before stdout was drained.
describe("bin: large output through a shell pipe", () => {
  it("--json arrives whole", async () => {
    const big = "<p>" + "figures 12% 345 users ".repeat(40) + "</p>";
    const server = createServer((q, r) => {
      if (q.url === "/robots.txt") { r.setHeader("content-type", "text/plain"); return r.end("User-agent: *\nAllow: /\n"); }
      r.setHeader("content-type", "text/html");
      r.end(`<html lang="en"><head><title>T</title></head><body><h1>H</h1>${big}</body></html>`);
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const port = (server.address() as AddressInfo).port;
    const bin = fileURLToPath(new URL("./bin.ts", import.meta.url));
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    const node = [process.execPath, ...process.execArgv.filter((a) => !a.startsWith("--test")), ...(process.execArgv.some((a) => /tsx/.test(a)) ? [] : ["--import", "tsx"]), bin, `http://127.0.0.1:${port}/`, "--json", "--max-pages", "1"].map(q).join(" ");
    const out = await new Promise<string>((done, fail) => {
      const p = spawn("sh", ["-c", `${node} 2>/dev/null | cat`], { stdio: ["ignore", "pipe", "ignore"] });
      let s = "";
      p.stdout.on("data", (d) => (s += d));
      p.on("close", () => done(s));
      p.on("error", fail);
    });
    server.close();
    assert.ok(out.length > 70_000, `expected output over 64 KiB, got ${out.length}`);
    assert.equal(typeof JSON.parse(out).score, "number");
  });
});
