// Sign ups from affiliate share links (T42): a native /account sign-in that CREATED the Shopify customer while the browser
// carries the affiliate link cookie is reported to IQON Health through the signed relay (counts only). Existing customers,
// sign-ins without the cookie and relay failures never report and never change the sign-in. Synthetic data.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "node:test";
import { CUSTOMER_A, CUSTOMER_NEW, env, handlers, Jar, request, SESSION_COOKIE, setup } from "./harness";
import { LINK_SIGNUP_CUSTOMER, LINK_SIGNUP_MAX_ACCOUNT_AGE_MS, LINK_SIGNUP_READ_BUDGET_MS, linkSignupCode, newAccountFromSignIn } from "@/lib/customer-account/link-signup";

const HEALTH = "https://health.test";
const SECRET = "synthetic-relay-credential-at-least-32-chars";
const relayEnv = { ...env, SHARED_AFFILIATE_HEALTH_ORIGIN: HEALTH, SHARED_AFFILIATE_PORTAL_ORIGIN: "https://www.iqondaily.com", SHARED_AFFILIATE_RELAY_SECRET: SECRET };
const location = (response: Response) => response.headers.get("location") || "";

test("pure rules: the link cookie yields an upper-case code or nothing; a customer counts as new only within the login's lifetime", () => {
  assert.equal(linkSignupCode(null), null);
  assert.equal(linkSignupCode("a=1; other=GRACIE10"), null);
  assert.equal(linkSignupCode("a=1; iqon_affiliate_code=gracie10; b=2"), "GRACIE10");
  assert.equal(linkSignupCode("iqon_affiliate_code=%20Gracie10%20"), "GRACIE10");
  assert.equal(linkSignupCode("iqon_affiliate_code=not%20a%20code"), null);
  assert.equal(linkSignupCode("iqon_affiliate_code=X"), null);
  assert.equal(linkSignupCode("iqon_affiliate_code=%E0%A4%A"), null, "a malformed percent escape is not a code and does not throw");
  assert.equal(LINK_SIGNUP_MAX_ACCOUNT_AGE_MS, 600_000);
  assert.match(LINK_SIGNUP_CUSTOMER, /^query IQONLinkSignupCustomer \{ customer \{ id creationDate emailAddress \{ emailAddress \} \} \}$/);
  const now = Date.UTC(2026, 11, 17, 18, 0, 0);
  const at = (ms: number) => new Date(now - ms).toISOString();
  const fresh = { id: CUSTOMER_NEW, creationDate: at(30_000), emailAddress: { emailAddress: "new.synthetic@example.test" } };
  assert.deepEqual(newAccountFromSignIn(fresh, CUSTOMER_NEW, now), { email: "new.synthetic@example.test" });
  assert.deepEqual(newAccountFromSignIn({ ...fresh, creationDate: at(LINK_SIGNUP_MAX_ACCOUNT_AGE_MS) }, CUSTOMER_NEW, now), { email: "new.synthetic@example.test" });
  assert.equal(newAccountFromSignIn({ ...fresh, creationDate: at(LINK_SIGNUP_MAX_ACCOUNT_AGE_MS + 1) }, CUSTOMER_NEW, now), null, "older than the login transaction: an existing customer");
  assert.equal(newAccountFromSignIn({ ...fresh, creationDate: "2026-05-02T10:00:00Z" }, CUSTOMER_NEW, now), null);
  assert.deepEqual(newAccountFromSignIn({ ...fresh, creationDate: at(-59_000) }, CUSTOMER_NEW, now), { email: "new.synthetic@example.test" }, "a minute of clock skew");
  assert.equal(newAccountFromSignIn({ ...fresh, creationDate: at(-61_000) }, CUSTOMER_NEW, now), null);
  assert.equal(newAccountFromSignIn({ ...fresh, id: CUSTOMER_A }, CUSTOMER_NEW, now), null, "the token must read as the signed-in customer");
  assert.equal(newAccountFromSignIn({ ...fresh, creationDate: undefined }, CUSTOMER_NEW, now), null);
  assert.equal(newAccountFromSignIn({ ...fresh, creationDate: "yesterday" }, CUSTOMER_NEW, now), null);
  assert.equal(newAccountFromSignIn(null, CUSTOMER_NEW, now), null);
  assert.deepEqual(newAccountFromSignIn({ ...fresh, emailAddress: null }, CUSTOMER_NEW, now), { email: null });
  assert.deepEqual(newAccountFromSignIn({ ...fresh, emailAddress: { emailAddress: " " } }, CUSTOMER_NEW, now), { email: null });
});

/** Sign in through the hosted page with the link cookie in the jar; Health's relay is intercepted. */
async function signInWithLink(t: ReturnType<typeof setup>, customer: string, cookie: string | null, health: (init: RequestInit) => Promise<Response> | Response) {
  const posts: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith(HEALTH)) { posts.push({ url: String(input), init: init! }); return health(init!); }
    return t.fetcher(input, init);
  }) as typeof fetch;
  const deps = { ...t.deps, env: relayEnv, fetcher };
  const jar = new Jar();
  if (cookie) jar.cookies.set("iqon_affiliate_code", cookie);
  const login = jar.take(await handlers.loginRoute(request("/account/login", jar), deps));
  const callback = new URL(t.provider.authorize(location(login), customer));
  const done = jar.take(await handlers.callbackRoute(request(callback.pathname + callback.search, jar), deps));
  return { jar, done, posts };
}
const makeRecent = (t: ReturnType<typeof setup>, customer: string, ageMs = 20_000) =>
  t.provider.mutate((state: { customers: Record<string, { creationDate: string }> }) => { state.customers[customer].creationDate = new Date(t.clock.now - ageMs).toISOString(); });
const reads = (t: ReturnType<typeof setup>) => t.provider.ledger().filter((e: { op: string; name?: string }) => e.op === "as" && e.name === "IQONLinkSignupCustomer").length;

test("a sign-in that created the customer, with the link cookie, is reported once: hash of the gid and HMAC of the email, signed, and the sign-in is unchanged", async () => {
  const t = setup();
  makeRecent(t, CUSTOMER_NEW);
  const { jar, done, posts } = await signInWithLink(t, CUSTOMER_NEW, "gracie10", () => new Response(JSON.stringify({ ok: true, counted: true }), { status: 202 }));
  assert.equal(done.status, 303);
  assert.equal(location(done), "/account");
  assert.ok(jar.cookies.has(SESSION_COOKIE), "signed in");
  assert.equal(reads(t), 1, "one extra customer read");
  assert.equal(posts.length, 1);
  const { url, init } = posts[0];
  assert.equal(url, `${HEALTH}/api/integrations/body/link-signups`);
  assert.equal(init.method, "POST");
  const body = JSON.parse(String(init.body));
  assert.deepEqual(body, {
    accountKey: createHash("sha256").update(`daily:${CUSTOMER_NEW}`).digest("hex"),
    code: "GRACIE10",
    emailHmac: createHmac("sha256", SECRET).update("new.synthetic@example.test").digest("hex"),
  });
  assert.doesNotMatch(String(init.body), /7003|shopify|synthetic|@/i, "no gid, email or name travels");
  const headers = new Headers(init.headers);
  assert.equal(headers.get("x-iqon-portal"), "https://www.iqondaily.com");
  assert.equal(headers.get("x-iqon-relay-secret"), SECRET);
  assert.ok(headers.get("x-iqon-click-timestamp") && headers.get("x-iqon-click-signature"), "signed like a click");
  for (const name of ["cookie", "authorization", "user-agent", "x-forwarded-for"]) assert.equal(headers.get(name), null, name);
});

test("an existing customer logging in with the link cookie is read once but never reported; no cookie means no read and no report", async () => {
  const t = setup();
  const existing = await signInWithLink(t, CUSTOMER_A, "GRACIE10", () => { throw new Error("must not be called"); });
  assert.equal(location(existing.done), "/account");
  assert.ok(existing.jar.cookies.has(SESSION_COOKIE));
  assert.equal(reads(t), 1);
  assert.equal(existing.posts.length, 0);
  const t2 = setup();
  makeRecent(t2, CUSTOMER_NEW);
  const bare = await signInWithLink(t2, CUSTOMER_NEW, null, () => { throw new Error("must not be called"); });
  assert.equal(location(bare.done), "/account");
  assert.equal(reads(t2), 0, "no cookie: the customer is not read again");
  assert.equal(bare.posts.length, 0);
  const t3 = setup();
  makeRecent(t3, CUSTOMER_NEW);
  const malformed = await signInWithLink(t3, CUSTOMER_NEW, "not%20a%20code", () => { throw new Error("must not be called"); });
  assert.equal(location(malformed.done), "/account");
  assert.equal(reads(t3), 0);
  assert.equal(malformed.posts.length, 0);
});

test("Health down, Health refusing, the customer read failing or the relay unconfigured: the sign-in still completes", async () => {
  for (const [name, health] of [
    ["connection refused", () => { throw new Error("ECONNREFUSED"); }],
    ["401 unsigned", () => new Response("no", { status: 401 })],
    ["202 counted:false", () => new Response(JSON.stringify({ ok: true, counted: false }), { status: 202 })],
  ] as const) {
    const t = setup();
    makeRecent(t, CUSTOMER_NEW);
    const { jar, done, posts } = await signInWithLink(t, CUSTOMER_NEW, "GRACIE10", health);
    assert.equal(location(done), "/account", name);
    assert.ok(jar.cookies.has(SESSION_COOKIE), name);
    assert.equal(posts.length, 1, name);
  }
  // The extra read fails after the session exists: signed in, nothing reported.
  const t = setup();
  makeRecent(t, CUSTOMER_NEW);
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith(HEALTH)) throw new Error("must not be called");
    if (init?.body && String(init.body).includes("IQONLinkSignupCustomer")) return new Response(JSON.stringify({ errors: [{ message: "Internal error" }] }), { status: 503, headers: { "content-type": "application/json" } });
    return t.fetcher(input, init);
  }) as typeof fetch;
  const jar = new Jar();
  jar.cookies.set("iqon_affiliate_code", "GRACIE10");
  const login = jar.take(await handlers.loginRoute(request("/account/login", jar), { ...t.deps, env: relayEnv, fetcher }));
  const callback = new URL(t.provider.authorize(location(login), CUSTOMER_NEW));
  const done = jar.take(await handlers.callbackRoute(request(callback.pathname + callback.search, jar), { ...t.deps, env: relayEnv, fetcher }));
  assert.equal(location(done), "/account");
  assert.ok(jar.cookies.has(SESSION_COOKIE));
  // Relay not configured on this deployment (the default test env): the read happens, nothing is sent anywhere.
  const t2 = setup();
  makeRecent(t2, CUSTOMER_NEW);
  const jar2 = new Jar();
  jar2.cookies.set("iqon_affiliate_code", "GRACIE10");
  const login2 = jar2.take(await handlers.loginRoute(request("/account/login", jar2), t2.deps));
  const callback2 = new URL(t2.provider.authorize(location(login2), CUSTOMER_NEW));
  const done2 = jar2.take(await handlers.callbackRoute(request(callback2.pathname + callback2.search, jar2), t2.deps));
  assert.equal(location(done2), "/account");
  assert.ok(jar2.cookies.has(SESSION_COOKIE));
});

test("a customer read slower than its budget is abandoned: the sign-in completes within the budget and nothing is reported", async () => {
  assert.equal(LINK_SIGNUP_READ_BUDGET_MS, 1500);
  const t = setup();
  makeRecent(t, CUSTOMER_NEW);
  let aborted = false;
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith(HEALTH)) throw new Error("must not be called");
    if (init?.body && String(init.body).includes("IQONLinkSignupCustomer")) {
      // Shopify never answers; only the handler's own abort ends the wait.
      return new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => { aborted = true; reject(init.signal?.reason); }));
    }
    return t.fetcher(input, init);
  }) as typeof fetch;
  const jar = new Jar();
  jar.cookies.set("iqon_affiliate_code", "GRACIE10");
  const login = jar.take(await handlers.loginRoute(request("/account/login", jar), { ...t.deps, env: relayEnv, fetcher }));
  const callback = new URL(t.provider.authorize(location(login), CUSTOMER_NEW));
  // AbortSignal.timeout keeps its timer unreferenced, so with nothing else pending the test runner would see an idle
  // event loop and cancel this test before the budget fires (as CI did); a referenced timer holds the loop open.
  const keepAlive = setInterval(() => {}, 250);
  const started = Date.now();
  let done: Response;
  try {
    done = jar.take(await handlers.callbackRoute(request(callback.pathname + callback.search, jar), { ...t.deps, env: relayEnv, fetcher }));
  } finally {
    clearInterval(keepAlive);
  }
  const waited = Date.now() - started;
  assert.equal(location(done), "/account");
  assert.ok(jar.cookies.has(SESSION_COOKIE));
  assert.ok(aborted, "the read was abandoned");
  assert.ok(waited >= LINK_SIGNUP_READ_BUDGET_MS - 50 && waited < LINK_SIGNUP_READ_BUDGET_MS + 2000, `waited ${waited}ms`);
});
