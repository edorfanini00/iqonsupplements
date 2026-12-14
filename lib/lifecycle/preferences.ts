import { escapeHtml } from "../orders/emails/format";
import { readLimitedBody } from "../orders/webhooks/handler";
import type { Env } from "../reviews/config";
import { DAY, PRIVATE_HEADERS, lifecycleConfig } from "./config";
import { verifyLifecycleToken, type Purpose } from "./token";
import { reminderDate, usageProduct } from "./products";
import type { LifecycleStore, Preference, Selection } from "./store";
export interface PreferenceDeps { env: Env; store: LifecycleStore | null; now?: () => Date }
const esc = escapeHtml;
export function preferenceDocument(content: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow"><title>Email preferences | IQON</title><style>
:root{color-scheme:light dark;--paper:#f6f3ec;--card:#fffcf6;--ink:#212923;--muted:#586257;--line:#c9cec2;--accent:#263e2c}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 system-ui,sans-serif}main{max-width:700px;margin:6vh auto;padding:32px}header{font-size:30px;font-weight:650;letter-spacing:.08em;margin-bottom:36px}.eyebrow{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}h1{font:400 clamp(32px,6vw,44px)/1.12 Georgia,serif;margin:12px 0 24px}h2{font:400 25px/1.2 Georgia,serif}.card{background:var(--card);border:1px solid var(--line);padding:28px;margin:24px 0}p{margin:14px 0}label{display:block;margin:22px 0 8px}select,input[type=date]{font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);padding:12px;width:100%;min-height:48px}button{font:inherit;cursor:pointer;padding:14px 18px;background:var(--accent);color:#fff;border:1px solid var(--accent);margin:12px 0;min-height:48px;width:100%}button.secondary{background:transparent;color:var(--ink);border-color:var(--line)}.consent{display:flex;gap:12px;align-items:flex-start}.consent input{width:22px;height:22px;flex-shrink:0;margin-top:3px;accent-color:var(--accent)}small,footer{color:var(--muted)}footer{margin-top:32px;font-size:13px}a{color:inherit}*:focus-visible{outline:3px solid #948058;outline-offset:4px}@media(max-width:480px){main{padding:24px 20px;margin:20px auto}.card{padding:20px}}@media(prefers-color-scheme:dark){:root{--paper:#141c17;--card:#202a23;--ink:#eeeade;--muted:#bac4b6;--line:#526050;--accent:#49684a}}
</style></head><body><main><header aria-label="IQON">IQON</header>${content}<footer>Product guidance and reorder emails only. No checkout changes or subscription enrollment.<br><a href="mailto:info@iqonhealth.com">Questions? Contact IQON care</a></footer></main></body></html>`;
}
function html(content: string, status = 200) { return new Response(preferenceDocument(content), { status, headers: { ...PRIVATE_HEADERS, "Content-Type": "text/html; charset=utf-8" } }); }
function hidden(name: string, value: string | number) { return `<input type="hidden" name="${name}" value="${esc(String(value))}">`; }
function stopForm(token: string, action = "/api/lifecycle/preferences") {
  return `<form method="post" action="${action}">${hidden("token", token)}${hidden("action", "stop")}<button class="secondary" type="submit">Stop product guidance and reorder emails</button></form>`;
}
function displayDate(iso: string) { return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }); }
function selectionFrom(form: URLSearchParams, pref: Preference, now: Date): Selection | null {
  const product = pref.delivery.products.find(p => p.lineId === form.get("product"));
  const start = form.get("start") ?? "", due = product ? reminderDate(product, start) : null;
  const today = now.toISOString().slice(0, 10);
  if (!product || !due || start < pref.delivery.deliveredAt.slice(0, 10) || start > today || due <= today || Date.parse(due) - now.getTime() > 366 * DAY) return null;
  return { product, start, due };
}
function screen(pref: Preference, token: string, now: Date, selection?: Selection) {
  const common = `<p class="eyebrow">Your email preferences</p><h1>A reminder, on your terms.</h1><p>Choose one product from this delivery. We will send one reorder reminder only after you confirm below. Opening this page changes nothing.</p>`;
  if (selection) {
    const p = usageProduct(selection.product.handle)!;
    return common + `<section class="card"><h2>Review your reminder</h2><p>${esc(p.title)}</p><p>${selection.product.quantity} container${selection.product.quantity === 1 ? "" : "s"} × ${p.supplyDays} days at directed use per container.</p><p>Start date: <strong>${displayDate(selection.start)}</strong><br>Reminder date: <strong>${displayDate(selection.due)}</strong></p><p>This estimate assumes one person uses these containers in sequence, starting on your chosen date. It is not a prediction of when you will run out. Actual use can differ.</p><form method="post" action="/api/lifecycle/preferences">${hidden("token", token)}${hidden("version", pref.version)}${hidden("product", selection.product.lineId)}${hidden("start", selection.start)}${hidden("action", "confirm")}<label class="consent"><input type="checkbox" name="consent" value="yes" required><span>I want IQON to email me one reorder reminder for this product on ${displayDate(selection.due)}. I can stop these emails at any time.</span></label><button type="submit">Confirm my reminder</button></form></section>${stopForm(token)}`;
  }
  const options = pref.delivery.products.flatMap(p => { const item = usageProduct(p.handle); return item?.supplyDays ? [`<option value="${esc(p.lineId)}">${esc(item.title)} · ${p.quantity} container${p.quantity === 1 ? "" : "s"} · ${item.supplyDays} days each</option>`] : []; });
  const unknown = pref.delivery.products.filter(p => !usageProduct(p.handle)?.supplyDays).map(p => esc(usageProduct(p.handle)?.title ?? "Product"));
  return common + (pref.status === "opted_in" && pref.selection ? `<p role="status">Your reminder is currently set for ${displayDate(pref.selection.due)}. Changes require a new confirmation.</p>` : "") + (options.length ? `<section class="card"><h2>Choose your timing</h2><form method="post" action="/api/lifecycle/preferences">${hidden("token", token)}${hidden("action", "preview")}<label for="product">Product and delivered quantity</label><select id="product" name="product" required><option value="">Choose a product</option>${options.join("")}</select><label for="start">When did you start this supply?</label><input id="start" type="date" name="start" min="${pref.delivery.deliveredAt.slice(0, 10)}" max="${now.toISOString().slice(0, 10)}" value="${pref.delivery.deliveredAt.slice(0, 10)}" required><p><small>We start with the confirmed delivery date. Change it if you began later. The next page shows your calculated reminder date before you agree.</small></p><button type="submit">Review reminder date</button></form></section>` : "") + (unknown.length ? `<p>No fixed supply duration is verified for ${unknown.join(", ")}. A reminder date cannot be calculated for these products.</p>` : "") + stopForm(token);
}
export async function handlePreferences(request: Request, d: PreferenceDeps, purpose: Purpose = "lifecycle-preferences") {
  const secret = lifecycleConfig(d.env).secret, now = d.now?.() ?? new Date();
  if (!secret || !d.store) return html("<h1>Preferences are temporarily unavailable.</h1><p>Please try again later.</p>", 503);
  if (request.method !== "GET" && request.method !== "POST") return html("<h1>Method not allowed.</h1>", 405);
  const url = new URL(request.url);
  let form = new URLSearchParams(), token = url.searchParams.get("token") ?? "";
  if (request.method === "POST") {
    // Preference changes require a same-origin browser POST. RFC8058 stop requests are purpose-bound separately.
    const origin = request.headers.get("origin");
    // no-referrer makes Chromium's native POST Origin null. Fetch Metadata still
    // attests same-origin navigation; cross-site/sandboxed forms cannot set it.
    const sameOrigin = origin === url.origin || (origin === "null" && request.headers.get("sec-fetch-site") === "same-origin");
    if (purpose === "lifecycle-preferences" && !sameOrigin) return html("<h1>Unable to confirm this request.</h1>", 403);
    if (!(request.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded")) return html("<h1>Invalid request.</h1>", 400);
    const body = await readLimitedBody(request, 8192, 1500);
    if (!body.ok) return html("<h1>Request could not be read.</h1>", body.status === 413 ? 413 : 408);
    form = new URLSearchParams(body.body.toString("utf8"));
    token = form.get("token") ?? token;
  }
  const id = verifyLifecycleToken(token, purpose, secret, now.getTime());
  if (!id) return html("<h1>This link is not active.</h1><p>Use the complete link from your IQON email. It may have expired.</p>", 400);
  try {
    const pref = await d.store.get(id);
    if (!pref) return html("<h1>This link is not active.</h1>", 400);
    const stopped = () => html("<h1>Your emails are stopped.</h1><p>You will no longer receive product guidance or reorder emails at this address, including reminders from other deliveries. An email already being sent may still arrive.</p>");
    if (await d.store.suppressed(pref.email_hash) || pref.status === "opted_out") return stopped();
    if (request.method === "POST" && (form.get("action") === "stop" || purpose === "lifecycle-unsubscribe")) {
      await d.store.suppress(pref.email_hash); return stopped();
    }
    if (purpose === "lifecycle-unsubscribe") return html(`<p class="eyebrow">Email preferences</p><h1>Stop these emails?</h1><p>Confirm to stop product guidance and reorder emails, including reminders from other deliveries. Opening this page does not unsubscribe you.</p>${stopForm(token, "/api/lifecycle/unsubscribe")}`);
    if (request.method === "GET") return html(screen(pref, token, now));
    const selection = selectionFrom(form, pref, now);
    if (!selection) return html("<h1>Choose a valid future reminder.</h1><p>Use a product with a fixed supply duration and a start date between delivery and today. The reminder must be after today. Return to your email to try again.</p>", 400);
    if (form.get("action") === "preview") return html(screen(pref, token, now, selection));
    const version = Number(form.get("version"));
    if (form.get("action") !== "confirm" || form.get("consent") !== "yes" || !form.has("version") || !Number.isSafeInteger(version) || version < 0) return html("<h1>Please explicitly confirm your reminder.</h1>", 400);
    if (!await d.store.consent(id, version, selection, now)) return html("<h1>Your preference has changed.</h1><p>This reminder may already be processing. Open your email link again to see the current preference or stop emails.</p>", 409);
    return html(`<p class="eyebrow">Preference saved</p><h1>Your reminder is set.</h1><p>You chose ${displayDate(selection.due)} for ${esc(usageProduct(selection.product.handle)!.title)}. You have not placed an order or joined a subscription.</p>${stopForm(token)}`);
  } catch { return html("<h1>Preferences are temporarily unavailable.</h1><p>Please try again later.</p>", 503); }
}
