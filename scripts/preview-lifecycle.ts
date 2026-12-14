/** Synthetic-only HTTP preview of the production preference handler and mail templates.
 * No Next build, database, Shopify or email provider access. Outputs belong in scratch/evidence.
 * node --import tsx scripts/preview-lifecycle.ts <output-directory>
 */
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { handlePreferences } from "../lib/lifecycle/preferences";
import { renderLifecycleEmail } from "../lib/lifecycle/emails";
import { signLifecycleToken } from "../lib/lifecycle/token";
import { DELIVERY, ENV, NOW, SECRET, preferenceFixture } from "../tests/lifecycle/fixtures";
const out = resolve(process.argv[2] ?? "/tmp/iqon-lifecycle-previews");
await mkdir(out, { recursive: true });
const emailsOnly = process.argv.includes("--emails-only");
let fixture = await preferenceFixture();
let origin = "";
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url!, origin);
    if (url.pathname.startsWith("/api/lifecycle/")) {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const request = new Request(url, { method: req.method, headers: req.headers as Record<string, string>, ...(req.method === "POST" ? { body: Buffer.concat(chunks) } : {}) });
      const response = await handlePreferences(request, { env: ENV, store: fixture.store, now: () => NOW }, url.pathname.endsWith("unsubscribe") ? "lifecycle-unsubscribe" : "lifecycle-preferences");
      res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text()); return;
    }
    if (url.pathname === "/usage.html" || url.pathname === "/reminder.html") {
      const p = structuredClone(fixture.pref); p.selection = { product: DELIVERY.products[0], start: "2026-12-10", due: "2027-02-08" };
      const email = renderLifecycleEmail(url.pathname === "/usage.html" ? "usage" : "reminder", p, signLifecycleToken(p.id, "lifecycle-preferences", SECRET, NOW.getTime()), signLifecycleToken(p.id, "lifecycle-unsubscribe", SECRET, NOW.getTime()), { assetOrigin: origin, siteUrl: "https://www.iqondaily.com/", supportEmail: "info@iqonhealth.com" });
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(email.html); return;
    }
    const file = resolve("public", `.${decodeURIComponent(url.pathname)}`);
    if (!file.startsWith(resolve("public") + "/")) throw new Error("path");
    const types: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2" };
    const bytes = await readFile(file);
    res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }); res.end(bytes);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
const addr = server.address(); assert.ok(addr && typeof addr !== "string"); origin = `http://127.0.0.1:${addr.port}`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const checks: string[] = [];
try {
  for (const variant of [{ name: "phone402-light", width: 402, dark: false }, { name: "phone402-dark", width: 402, dark: true }, { name: "desktop1280", width: 1280, dark: false }]) {
    fixture = await preferenceFixture();
    const context = await browser.newContext({ viewport: { width: variant.width, height: 900 }, colorScheme: variant.dark ? "dark" : "light", deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);

    const capture = async (name: string) => { assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await page.screenshot({ path: resolve(out, `${name}-${variant.name}.png`), fullPage: true }); };
    if (!emailsOnly) {
    const token = signLifecycleToken(fixture.pref.id, "lifecycle-preferences", SECRET, NOW.getTime());
    const response = await page.goto(`${origin}/api/lifecycle/preferences?token=${token}`);
    assert.equal(response?.status(), 200); assert.equal(fixture.store.changes, 0);

    await capture("preferences");
    await page.selectOption("#product", "93001");
    await page.getByRole("button", { name: "Review reminder date", exact: true }).click();
    await page.getByRole("heading", { name: "Review your reminder" }).waitFor();
    assert.equal(await page.getByRole("checkbox").isChecked(), false); assert.equal(fixture.store.changes, 0);
    assert.match(await page.locator("main").innerText(), /February 8, 2027/); await capture("confirm");
    await page.getByRole("checkbox").check(); await page.getByRole("button", { name: "Confirm my reminder", exact: true }).click();
    await page.getByRole("heading", { name: "Your reminder is set." }).waitFor(); assert.equal(fixture.store.changes, 1); await capture("saved");
    await page.getByRole("button", { name: "Stop product guidance and reorder emails", exact: true }).click();
    await page.getByRole("heading", { name: "Your emails are stopped." }).waitFor(); assert.equal(fixture.store.changes, 2); await capture("stopped");
    }
    for (const kind of ["usage", "reminder"] as const) {
      await page.goto(`${origin}/${kind}.html`); await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator("img").evaluateAll(imgs => imgs.every(img => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0)), true);
      await capture(kind);
    }
    checks.push(`${variant.name}: ${emailsOnly ? "email refresh" : "safe GET, preview without mutation, unchecked consent, real POST save/stop"}, no overflow, usage/reminder assets loaded`);
    await context.close();
  }
  const p = fixture.pref; p.selection = { product: DELIVERY.products[0], start: "2026-12-10", due: "2027-02-08" };
  for (const kind of ["usage", "reminder"] as const) {
    const rendered = renderLifecycleEmail(kind, p, "SYNTHETIC-PREVIEW-NOT-A-LIVE-TOKEN", "SYNTHETIC-PREVIEW-NOT-A-LIVE-TOKEN");
    await writeFile(resolve(out, `${kind}.html`), rendered.html); await writeFile(resolve(out, `${kind}.txt`), rendered.text);
  }
  await writeFile(resolve(out, emailsOnly ? "email-browser-checks.json" : "browser-checks.json"), JSON.stringify({ source: "production handler via synthetic HTTP server; no Next build", checks }, null, 2));
  console.log(JSON.stringify({ screenshots: emailsOnly ? 6 : 18, checks }));
} finally { await browser.close(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); }
