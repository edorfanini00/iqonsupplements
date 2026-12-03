// Google Ads "Unapproved substances" guard (2 Dec 2026), served pages: the real production build
// (`npm run build:vercel`) under `next start`, with the offline synthetic Shopify hook used by the attribution e2e.
// Every skincare and supplement product page, the skincare/supplement collections, the sitemap and every JS chunk
// the copper cream page loads must contain no "ghk" (any case). No request leaves the machine.
//   npm run build:vercel && node --test --test-concurrency=1 tests/e2e/ad-policy-served.e2e.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {fileURLToPath, pathToFileURL} from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const port = Number(process.env.AD_POLICY_PORT || 3993), base = `http://127.0.0.1:${port}`;
const FLAGGED = /ghk/i;
const COPPER = "copper-peptide-restore-cream";
const skincare = JSON.parse(fs.readFileSync(path.join(root, "lib/skincare-range.json"), "utf8")).map(p => p.id);
const skincareActive = ["enzyme-gel-cleanser", "exfoliating-pads", "hyaluronic-serum", "retinol-rx", "hydra-c-ferulic-serum", "peptide-anti-wrinkle-day-cream", COPPER, "firming-peptide-eye-gel"];
const supplements = ["creatine-monohydrate", "hydrolyzed-collagen-peptides", "collagen-peptides-chocolate", "colostrum-powder", "gut-health", "keto-5", "glp-1-support", "liver-support", "nmn", "resveratrol", "hair-skin-nails-gummies"];
const PAGES = ["/", "/skincare", "/collections/skincare", "/collections/supplements", "/collections/all", "/sitemap.xml",
  ...[...new Set([...skincareActive, ...skincare, ...supplements])].map(id => `/products/${id}`)];

let server;
test.before(async () => {
  try { await fetch(base); throw Error(`port ${port} already occupied`); } catch (e) { if (e.message.includes("occupied")) throw e; }
  const log = fs.openSync(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "iqon-ad-policy-")), "server.log"), "w");
  server = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)], {cwd: root, stdio: ["ignore", log, log],
    env: {...process.env, NODE_ENV: "production", VERCEL_ENV: "production", FAKE_SHOPIFY: "live", FAKE_CATALOG: "purchase-clarity", FAKE_POLICIES: "",
      SHOPIFY_STORE_DOMAIN: "nr9zd0-t5.myshopify.com", SHOPIFY_STOREFRONT_PRIVATE_TOKEN: "test-token", NEXT_PUBLIC_META_PIXEL_ID: "",
      NODE_OPTIONS: `--import ${pathToFileURL(path.join(root, "tests/e2e/attribution-shopify-hook.mjs"))}`}});
  process.on("exit", () => server.kill("SIGTERM"));
  for (let i = 0; ; i++) {
    try { if ((await fetch(base + "/approach")).status) break; } catch {}
    if (i > 120 || server.exitCode !== null) throw Error("next start did not become ready");
    await new Promise(r => setTimeout(r, 500));
  }
});
test.after(() => server?.kill("SIGTERM"));

test("served skincare and supplement pages contain no GHK wording", async () => {
  for (const url of PAGES) {
    const res = await fetch(base + url, {headers: {accept: "text/html"}});
    const body = await res.text();
    assert.equal(res.status, 200, url);
    if (url !== "/sitemap.xml") assert.ok(body.length > 2000, `${url} rendered content`);
    assert.doesNotMatch(body, FLAGGED, url);
  }
});

test("the copper cream page renders the approved copper peptide wording, and its JS carries no GHK", async () => {
  const html = await (await fetch(`${base}/products/${COPPER}`)).text();
  assert.match(html, /<h1[^>]*>Copper Peptide Restore Cream<\/h1>/);
  assert.match(html, /<div class="fact-art-value"><strong[^>]*>Copper tripeptide-1<\/strong><span>copper peptide<\/span>/, "hero fact");
  for (const text of [
    "Copper peptide with three supporting peptides.",
    "alt=\"Molecular structure of Copper tripeptide-1\"",
    "<strong>Copper tripeptide-1</strong></div>",
    "Copper tripeptide-1 joins three other peptides in this cream. The blend brings peptide care into a moisturizing step for a firmer-looking finish.",
    "Copper tripeptide-1 joins three other peptides in a richer moisturizing step.",
  ]) assert.ok(html.includes(text), `copper page renders: ${text}`);
  const chunks = [...new Set([...html.matchAll(/\/_next\/static\/[^"'\s\\]+\.js/g)].map(m => m[0]))];
  assert.ok(chunks.length > 3, "page references its JS chunks");
  for (const chunk of chunks) {
    const res = await fetch(base + chunk);
    assert.equal(res.status, 200, chunk);
    assert.doesNotMatch(await res.text(), FLAGGED, chunk);
  }
});
