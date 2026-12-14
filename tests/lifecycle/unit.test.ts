import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { lifecycleConfig, DAY } from "../../lib/lifecycle/config";
import { signLifecycleToken, verifyLifecycleToken } from "../../lib/lifecycle/token";
import { mapDeliveries } from "../../lib/lifecycle/delivery";
import { reminderDate, usageProduct } from "../../lib/lifecycle/products";
import { handlePreferences } from "../../lib/lifecycle/preferences";
import { renderLifecycleEmail } from "../../lib/lifecycle/emails";
import { runLifecycleJob } from "../../lib/lifecycle/job";
import { DELIVERY, NOW, ENV, SECRET, EMAIL, rawDelivery, preferenceFixture } from "./fixtures";
import { visibleText, DASH } from "../orders/fixtures";

test("independent usage/reminder permissions default OFF and ignore review approval", async () => {
  for (const env of [{}, { REVIEW_REQUESTS_ENABLED: "true" }, { ...ENV, SUPPLEMENTS_LIFECYCLE_ENABLED: "false" }]) {
    assert.equal(lifecycleConfig(env).usage, false); assert.equal(lifecycleConfig(env).reminders, false);
    const result = await runLifecycleJob({ env } as Parameters<typeof runLifecycleJob>[0]);
    assert.equal(result.status, 200); assert.equal(result.body.sentUsage, 0); assert.equal(result.body.sentReminders, 0);
  }
  assert.equal(lifecycleConfig({ ...ENV, LIFECYCLE_REMINDERS_ENABLED: "false" }).usage, true);
  assert.equal(lifecycleConfig({ ...ENV, LIFECYCLE_USAGE_ENABLED: "false" }).reminders, true);
  assert.equal(lifecycleConfig({ ...ENV, LIFECYCLE_USAGE_ENABLED: " true " }).usage, false);
});

test("tokens are opaque references, purpose bound, expiring and tamper resistant", async () => {
  const { pref } = await preferenceFixture();
  const token = signLifecycleToken(pref.id, "lifecycle-preferences", SECRET, NOW.getTime());
  assert.equal(verifyLifecycleToken(token, "lifecycle-preferences", SECRET, NOW.getTime()), pref.id);
  assert.equal(verifyLifecycleToken(token, "lifecycle-unsubscribe", SECRET, NOW.getTime()), null);
  assert.equal(verifyLifecycleToken(token, "lifecycle-preferences", SECRET, NOW.getTime() + 180 * DAY), null);
  assert.equal(verifyLifecycleToken(token, "lifecycle-preferences", SECRET, NOW.getTime() - 1000), null);
  for (const bad of [token.replace(/^./, "!"), token + "x", token.split(".")[0] + "." + "A".repeat(43), "x".repeat(2000)]) assert.equal(verifyLifecycleToken(bad, "lifecycle-preferences", SECRET, NOW.getTime()), null);
  assert.equal(verifyLifecycleToken(token, "lifecycle-preferences", "short", NOW.getTime()), null);
  const payload = Buffer.from(token.split(".")[0], "base64url").toString();
  for (const privateValue of [EMAIL, DELIVERY.orderId, DELIVERY.products[0].handle]) assert.ok(!payload.includes(privateValue));
});

test("only complete Shopify delivered status plus timestamp qualifies, never shipment", () => {
  assert.deepEqual(mapDeliveries(rawDelivery(), DELIVERY.orderId, NOW), [DELIVERY]);
  for (const change of [
    (r: ReturnType<typeof rawDelivery>) => { r.fulfillments![0].displayStatus = "IN_TRANSIT"; },
    (r: ReturnType<typeof rawDelivery>) => { delete r.fulfillments![0].deliveredAt; },
    (r: ReturnType<typeof rawDelivery>) => { r.fulfillments![0].deliveredAt = "2030-01-01"; },
    (r: ReturnType<typeof rawDelivery>) => { r.fulfillments![0].fulfillmentLineItems!.pageInfo!.hasNextPage = true; },
    (r: ReturnType<typeof rawDelivery>) => { r.displayFinancialStatus = "PARTIALLY_REFUNDED"; },
    (r: ReturnType<typeof rawDelivery>) => { r.cancelledAt = NOW.toISOString(); },
    (r: ReturnType<typeof rawDelivery>) => { delete r.test; },
    (r: ReturnType<typeof rawDelivery>) => { r.fulfillments![0].fulfillmentLineItems!.nodes![0].lineItem!.currentQuantity = 0; },
  ]) { const raw = rawDelivery(); change(raw); assert.deepEqual(mapDeliveries(raw, DELIVERY.orderId, NOW), []); }
});

test("T4 duration uses delivered quantity; unknown and variable durations stay unknown", () => {
  assert.equal(reminderDate(DELIVERY.products[0], "2026-12-10"), "2027-02-08");
  for (const handle of ["creatine-monohydrate", "colostrum-powder", "collagen-peptides-chocolate", "retinol-rx", "unknown"]) assert.equal(reminderDate({ handle, quantity: 1, lineId: "1" }, "2026-12-10"), null);
  assert.equal(reminderDate(DELIVERY.products[0], "2026-02-30"), null);
  assert.equal(reminderDate({ ...DELIVERY.products[0], quantity: 0 }, "2026-12-10"), null);
  assert.match(usageProduct("retinol-rx")!.warnings.join(" "), /pregnant or breastfeeding/);
  assert.match(usageProduct("retinol-rx")!.warnings.join(" "), /SPF 30/);
  assert.match(usageProduct("retinol-rx")!.warnings.join(" "), /persistent irritation/);
});

function request(token: string, fields?: Record<string, string>, origin = "https://www.iqondaily.com") {
  return fields ? new Request("https://www.iqondaily.com/api/lifecycle/preferences", { method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token, ...fields }) }) : new Request(`https://www.iqondaily.com/api/lifecycle/preferences?token=${token}`);
}
test("GET and date preview do not consent; unchecked explicit POST is required; replay cannot overwrite", async () => {
  const { store, pref } = await preferenceFixture(); const deps = { store, env: ENV, now: () => NOW };
  const token = signLifecycleToken(pref.id, "lifecycle-preferences", SECRET, NOW.getTime());
  let response = await handlePreferences(request(token), deps), body = await response.text();
  assert.equal(response.status, 200); assert.equal(store.changes, 0);
  assert.match(body, /No fixed supply duration is verified for Retinol Rx/);
  for (const value of [EMAIL, DELIVERY.orderId, "<script"]) assert.ok(!body.includes(value));
  assert.match(response.headers.get("content-security-policy")!, /default-src 'none'/);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  const choice = { action: "preview", product: "93001", start: "2026-12-10" };
  response = await handlePreferences(request(token, choice), deps); body = await response.text();
  assert.equal(response.status, 200); assert.equal(store.changes, 0); assert.match(body, /February 8, 2027/);
  assert.match(body, /type="checkbox" name="consent" value="yes" required/); assert.doesNotMatch(body, /\bchecked\b/);
  const confirm = { ...choice, action: "confirm", version: "0" };
  assert.equal((await handlePreferences(request(token, confirm), deps)).status, 400);
  assert.equal((await handlePreferences(request(token, { ...confirm, consent: "yes" }, "https://untrusted.test"), deps)).status, 403);
  assert.equal((await handlePreferences(request(token, { ...confirm, consent: "yes" }), deps)).status, 200);
  assert.equal(store.changes, 1);
  assert.equal((await handlePreferences(request(token, { ...confirm, consent: "yes" }), deps)).status, 409);
  assert.equal(store.changes, 1);
});

test("unknown durations, forged products, invalid dates and expiry cannot opt in", async () => {
  const { store, pref } = await preferenceFixture(); const deps = { store, env: ENV, now: () => NOW };
  const token = signLifecycleToken(pref.id, "lifecycle-preferences", SECRET, NOW.getTime());
  for (const fields of [{ product: "93002", start: "2026-12-10" }, { product: "forged", start: "2026-12-10" }, { product: "93001", start: "2026-02-30" }, { product: "93001", start: "2030-01-01" }]) assert.equal((await handlePreferences(request(token, { ...fields, action: "confirm", consent: "yes", version: "0" }), deps)).status, 400);
  const expired = signLifecycleToken(pref.id, "lifecycle-preferences", SECRET, NOW.getTime() - 181 * DAY);
  assert.equal((await handlePreferences(request(expired), deps)).status, 400); assert.equal(store.changes, 0);
});

test("unsubscribe GET is safe, purpose cannot grant consent, POST stops all lifecycle deliveries", async () => {
  const { store, pref } = await preferenceFixture(); const deps = { store, env: ENV, now: () => NOW };
  const unsub = signLifecycleToken(pref.id, "lifecycle-unsubscribe", SECRET, NOW.getTime());
  assert.equal((await handlePreferences(request(unsub), deps)).status, 400);
  assert.equal((await handlePreferences(request(unsub), deps, "lifecycle-unsubscribe")).status, 200); assert.equal(store.changes, 0);
  assert.equal((await handlePreferences(request(unsub, { "List-Unsubscribe": "One-Click" }), deps, "lifecycle-unsubscribe")).status, 200);
  assert.equal(await store.suppressed(pref.email_hash), true);
  assert.equal((await store.get(pref.id))!.status, "opted_out");
});

test("usage and reminder templates retain label cautions and brand shell without dash copy", async () => {
  const { pref } = await preferenceFixture();
  pref.selection = { product: DELIVERY.products[0], start: "2026-12-10", due: "2027-02-08" };
  for (const kind of ["usage", "reminder"] as const) {
    const rendered = renderLifecycleEmail(kind, pref, "synthetic", "synthetic");
    const visible = visibleText(rendered.html);
    assert.equal(DASH.test(visible), false); assert.match(rendered.headers["List-Unsubscribe-Post"], /One-Click/);
    assert.ok(!visible.includes(EMAIL) && !visible.includes(DELIVERY.orderId));
    if (kind === "usage") { assert.match(visible, /SPF 30/); assert.match(visible, /3 to 4 times per week/); assert.match(visible, /pregnant or breastfeeding/); }
    else { assert.match(visible, /2 containers, 30 days per container/); assert.match(visible, /no automatic order or subscription/); }
  }
  const directions = JSON.parse(readFileSync("lib/lifecycle/verified-directions.json", "utf8"));
  assert.equal(Object.keys(directions).length, 19);
});

test("no-referrer native POST accepts browser same-origin metadata, never cross-site null Origin", async () => {
  const { store, pref } = await preferenceFixture();
  const token = signLifecycleToken(pref.id, "lifecycle-preferences", SECRET, NOW.getTime());
  for (const site of ["cross-site", "same-site", "none", ""]) {
    const req = request(token, { action: "preview", product: "93001", start: "2026-12-10" }, "null");
    req.headers.set("sec-fetch-site", site);
    assert.equal((await handlePreferences(req, { store, env: ENV, now: () => NOW })).status, 403);
  }
  const req = request(token, { action: "preview", product: "93001", start: "2026-12-10" }, "null");
  req.headers.set("sec-fetch-site", "same-origin");
  assert.equal((await handlePreferences(req, { store, env: ENV, now: () => NOW })).status, 200);
  assert.equal(store.changes, 0);
});
