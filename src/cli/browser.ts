import { createRequire } from "node:module";
import { compactAxTree } from "../engine/axFromCdp";
import type { AxTree } from "../engine/accessibilityAnalysis";

/**
 * Optional --browser mode. Runs the page in the user's OWN Chrome (through playwright-core) so the
 * rendered HTML and the browser's accessibility tree are measured on the user's machine. Nothing is
 * sent to Zyntlox. playwright-core is an optional peer dependency: without it (or without a Chrome
 * to launch) the audit continues on the served HTML and the tests that need a browser stay
 * "not verified".
 */
export type Rendered =
  | { ok: true; html: string; finalUrl: string; axTree: AxTree; browserVersion: string }
  | { ok: false; reason: string };

interface PwPage {
  goto(url: string, o: { waitUntil: string; timeout: number }): Promise<{ status(): number } | null>;
  waitForTimeout(ms: number): Promise<void>;
  content(): Promise<string>;
  url(): string;
  context(): { newCDPSession(p: PwPage): Promise<{ send(m: string): Promise<{ nodes?: unknown[] }> }> };
}
interface PwBrowser { newPage(): Promise<PwPage>; version(): string; close(): Promise<void> }
interface PwChromium { launch(o: Record<string, unknown>): Promise<PwBrowser> }

export function loadChromium(): PwChromium | null {
  const places = [import.meta.url, `file://${process.cwd()}/`];
  for (const base of places) {
    for (const name of ["playwright-core", "playwright"]) {
      try {
        const mod = createRequire(base)(name) as { chromium?: PwChromium };
        if (mod.chromium) return mod.chromium;
      } catch { /* not installed here */ }
    }
  }
  return null;
}

export async function renderWithLocalBrowser(url: string, deps: { chromium?: PwChromium | null; timeoutMs?: number } = {}): Promise<Rendered> {
  const chromium = deps.chromium === undefined ? loadChromium() : deps.chromium;
  if (!chromium) {
    return { ok: false, reason: "--browser needs the playwright-core package (npm install -g playwright-core) and a Chrome or Chromium on this computer." };
  }
  const timeout = deps.timeoutMs ?? 30000;
  const exe = process.env.ZYNTLOX_CHROME_PATH;
  let browser: PwBrowser | null = null;
  try {
    const attempts: Record<string, unknown>[] = exe ? [{ executablePath: exe, headless: true }] : [{ channel: "chrome", headless: true }, { headless: true }];
    let lastErr: unknown = null;
    for (const o of attempts) {
      try { browser = await chromium.launch(o); break; } catch (e) { lastErr = e; }
    }
    if (!browser) return { ok: false, reason: `Could not start Chrome (${lastErr instanceof Error ? lastErr.message.split("\n")[0] : "unknown error"}). Set ZYNTLOX_CHROME_PATH to a Chrome or Chromium executable.` };
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: "load", timeout });
    await page.waitForTimeout(1500); // let scripts that run right after load finish
    const html = await page.content();
    const cdp = await page.context().newCDPSession(page);
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    return { ok: true, html, finalUrl: page.url(), axTree: compactAxTree(nodes), browserVersion: browser.version() };
  } catch (e) {
    return { ok: false, reason: `The browser step failed (${e instanceof Error ? e.message.split("\n")[0] : "unknown error"}).` };
  } finally {
    await browser?.close().catch(() => {});
  }
}
