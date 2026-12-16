// Offline upstream for the "share link, then sign in" browser test (tests/e2e/affiliate-link-login.e2e.mjs): the
// affiliate share-link Shopify fixture (synthetic Storefront cart with discount codes + read-only Admin discount lookup,
// tests/e2e/affiliate-link-hook.mjs) plus the MOCK customer-account provider for https://shopify.com/* token, JWKS and
// GraphQL calls (tests/customer-account/fake-provider.mjs). Every other external request is refused. Nothing leaves the machine.
import "./affiliate-link-hook.mjs";
import { createFakeProvider } from "../customer-account/fake-provider.mjs";

const provider = createFakeProvider({origin: process.env.CUSTOMER_ACCOUNT_PUBLIC_ORIGIN, file: process.env.FAKE_CUSTOMER_ACCOUNT_STATE});
const inner = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.startsWith("https://shopify.com/")) return (await provider.fetch(url, init)) ?? new Response("MOCK: unknown provider route", {status: 404});
  return inner(input, init);
};
