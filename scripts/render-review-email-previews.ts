/**
 * Render the review-request and review-reminder email previews to HTML, TXT,
 * and (optionally) PNG screenshots at 390px light, 390px dark, and 1280px desktop.
 *
 *   node --import tsx scripts/render-review-email-previews.ts --out docs/emails [--screenshots] [--asset-origin http://127.0.0.1:8765]
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewBrandConfig } from "../lib/reviews/config";
import { buildReviewEmailPreviews } from "./review-email-preview-data";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(flag("--out") ?? "docs/emails");
const shotOrigin = flag("--asset-origin");
mkdirSync(out, { recursive: true });

const production = reviewBrandConfig({});
for (const { slug, email } of buildReviewEmailPreviews(production)) {
  writeFileSync(join(out, `${slug}.html`), email.html);
  const headerLines = Object.entries(email.headers).map(([k, v]) => `${k}: ${v}`);
  writeFileSync(
    join(out, `${slug}.txt`),
    `Subject: ${email.subject}\nPreheader: ${email.preheader}\n${headerLines.join("\n")}\n\n${email.text}\n`,
  );
  console.log(`wrote ${slug}.html / .txt  subject="${email.subject}"`);
}

interface Variant {
  suffix: string;
  width: number;
  dark: boolean;
}

const VARIANTS: Variant[] = [
  { suffix: "mobile-390", width: 390, dark: false },
  { suffix: "desktop-1280", width: 1280, dark: false },
  { suffix: "mobile-390-dark", width: 390, dark: true },
];

type Shot = { file: string; png: string; v: Variant };

interface PwPage {
  goto(url: string, o: object): Promise<unknown>;
  screenshot(o: object): Promise<unknown>;
}
interface PwContext {
  newPage(): Promise<PwPage>;
  close(): Promise<void>;
}
interface PwBrowser {
  newContext(o: object): Promise<PwContext>;
  close(): Promise<void>;
}
interface Pw {
  chromium: { launch(o: object): Promise<PwBrowser> };
}

async function loadPlaywright(): Promise<Pw> {
  for (const specifier of [process.env.PLAYWRIGHT_CORE_PATH, "playwright-core", "playwright"].filter(Boolean) as string[]) {
    try {
      const target = specifier.startsWith("/") ? pathToFileURL(join(specifier, "index.mjs")).href : specifier;
      const mod = (await import(target)) as Pw & { default?: Pw };
      const pw = mod.chromium ? mod : mod.default ?? null;
      if (pw) return pw;
    } catch {
      // try next
    }
  }
  throw new Error("playwright-core could not be loaded");
}

async function shootWithPlaywright(pw: Pw, shots: Shot[]) {
  const browser = await pw.chromium.launch({
    headless: true,
    ...(existsSync(CHROME) ? { executablePath: CHROME } : {}),
  });
  try {
    for (const { file, png, v } of shots) {
      const context = await browser.newContext({
        viewport: { width: v.width, height: 900 },
        deviceScaleFactor: 2,
        colorScheme: v.dark ? "dark" : "light",
      });
      try {
        const page = await context.newPage();
        await page.goto(pathToFileURL(file).href, { waitUntil: "networkidle", timeout: 30_000 });
        await page.screenshot({ path: png, fullPage: true });
      } finally {
        await context.close();
      }
      console.log(`shot ${png}`);
    }
  } finally {
    await browser.close();
  }
}

if (args.includes("--screenshots")) {
  const brand = shotOrigin ? { ...production, assetOrigin: shotOrigin.replace(/\/$/, "") } : production;
  const tmp = mkdtempSync(join(tmpdir(), "iqon-review-email-shots-"));
  try {
    const shots: Shot[] = [];
    for (const { slug, email } of buildReviewEmailPreviews(brand)) {
      const file = join(tmp, `${slug}.html`);
      writeFileSync(file, email.html);
      for (const v of VARIANTS) {
        shots.push({ file, png: join(out, `${slug}-${v.suffix}.png`), v });
      }
    }
    const pw = await loadPlaywright();
    await shootWithPlaywright(pw, shots);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
