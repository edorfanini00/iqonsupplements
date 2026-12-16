/**
 * Server-only: report one counted IQON Daily share-link click to IQON Health, the single store for click counts.
 * Uses the existing server-to-server relay identity (x-iqon-portal + Origin + shared secret, the same credential the
 * affiliate relay uses) plus an HMAC-SHA256 of the timestamped body with that secret, so Health accepts it only from
 * this storefront and only fresh. Fire-and-forget: scheduled after the redirect is sent, 3 second timeout, every
 * error swallowed. The body is {code, source}: no IP, user agent or visitor id.
 */
import { createHmac } from "node:crypto";
import { after } from "next/server";
import { sharedRelayConfig } from "./affiliates/shared-relay";
import type { LinkClickSource } from "./affiliate-link-clicks";

type Env = Record<string, string | undefined>;
type Transport = (input: string | URL, init?: RequestInit) => Promise<Response>;

export const LINK_CLICK_REPORT_PATH = "/api/integrations/body/link-clicks";
export const CLICK_RELAY_TIMESTAMP_HEADER = "x-iqon-click-timestamp";
export const CLICK_RELAY_SIGNATURE_HEADER = "x-iqon-click-signature";
export const LINK_CLICK_REPORT_TIMEOUT_MS = 3000;

export function signClickRelay(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}\n${body}`).digest("hex");
}

/** POST the click to Health. Resolves true when Health accepted it; never throws, never waits longer than 3 s. */
export async function reportLinkClick(
  code: string,
  source: LinkClickSource,
  options: { env?: Env; fetch?: Transport; now?: () => number } = {},
): Promise<boolean> {
  let config: ReturnType<typeof sharedRelayConfig>;
  try {
    config = sharedRelayConfig(options.env ?? process.env);
  } catch {
    return false; // Relay not configured on this deployment: nothing to report to.
  }
  try {
    const body = JSON.stringify({ code, source });
    const timestamp = String(Math.floor((options.now ?? Date.now)() / 1000));
    const response = await (options.fetch ?? fetch)(new URL(LINK_CLICK_REPORT_PATH, config.health), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        origin: config.portal,
        "x-iqon-portal": config.portal,
        "x-iqon-relay-secret": config.secret,
        [CLICK_RELAY_TIMESTAMP_HEADER]: timestamp,
        [CLICK_RELAY_SIGNATURE_HEADER]: signClickRelay(config.secret, timestamp, body),
      },
      body,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(LINK_CLICK_REPORT_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => {});
    return response.status === 202;
  } catch {
    return false;
  }
}

export type ClickReporter = (code: string, source: LinkClickSource) => void;

/** Default reporter: runs after the response is sent (next/server after), so it can never delay the redirect. */
export const reportLinkClickAfterResponse: ClickReporter = (code, source) => {
  const task = () => reportLinkClick(code, source).then(() => undefined);
  try {
    after(task);
  } catch {
    // Outside a request scope (scripts, unit tests): still fire-and-forget.
    void task().catch(() => {});
  }
};
