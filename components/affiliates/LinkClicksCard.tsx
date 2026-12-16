"use client";
/**
 * The affiliate's share links, one card each, named by what they sell
 * (LINK_LABELS: "Peptides" for the iqonhealth.com link, "Supplements &
 * Skincare" for the iqondaily.com link; owner steer 2026-12-16): label with the
 * domain as small secondary text, the link and a Copy button, then clicks and
 * the orders that used that code today / 7 days / 30 days / all time (New York
 * days) as four tiles (2 x 2 on a phone, 4 across from sm). IQON Health keeps
 * the single counter store; this card reads it through the relayed
 * GET /api/affiliates/link-clicks. A measure that cannot be read is named in
 * one "not available" line (never a made-up 0, never a dash).
 */
import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { LINK_LABELS } from "@/lib/affiliate-link-clicks";

type WindowCounts = { today: number; d7: number; d30: number; all: number };
type LinkEntry = { code: string; url: string; clicks: WindowCounts | null; orders: WindowCounts | null };
type Payload = { timeZone: string; today: string; health: LinkEntry | null; daily: LinkEntry | null };

const WINDOWS: { key: keyof WindowCounts; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "d7", label: "7 days" },
  { key: "d30", label: "30 days" },
  { key: "all", label: "All time" },
];

const isCounts = (v: unknown): v is WindowCounts =>
  !!v && typeof v === "object" && WINDOWS.every((w) => Number.isFinite((v as Record<string, unknown>)[w.key]));
const asEntry = (v: unknown): LinkEntry | null => {
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  if (typeof e.code !== "string" || typeof e.url !== "string") return null;
  return { code: e.code, url: e.url, clicks: isCounts(e.clicks) ? e.clicks : null, orders: isCounts(e.orders) ? e.orders : null };
};

const n = (value: number) => value.toLocaleString("en-US");

/** "iqonhealth.com/r/CODE": the code stays visible on a phone; Copy takes the full URL. */
const displayUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "");

function CopyLinkButton({ label, url }: { label: string; url: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state !== "copied") return;
    const id = window.setTimeout(() => setState("idle"), 2000);
    return () => window.clearTimeout(id);
  }, [state]);
  return (
    <>
      <button
        type="button"
        aria-label={state === "copied" ? `${label} link copied` : `Copy ${label} link`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setState("copied");
          } catch {
            setState("failed");
          }
        }}
        className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-[10px] uppercase tracking-[0.18em] font-sans bg-[#20282c] text-white hover:bg-[#20282c]/90 transition-colors shrink-0"
      >
        {state === "copied" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
        {state === "copied" ? "Copied" : "Copy link"}
      </button>
      {state === "failed" ? (
        <p role="alert" className="basis-full text-xs opacity-70">
          Copy is blocked here. Select the link above to copy it.
        </p>
      ) : null}
    </>
  );
}

function LinkStats({ link, entry, testId }: { link: keyof typeof LINK_LABELS; entry: LinkEntry; testId: string }) {
  const { label, domain } = LINK_LABELS[link];
  const missing = [entry.clicks ? null : "Clicks", entry.orders ? null : "Orders"].filter(Boolean);
  return (
    <div data-testid={testId} className="rounded-lg border border-[#20282c]/10 bg-white/70 p-4 sm:p-5">
      <h3 className="text-base font-medium leading-tight">{label}</h3>
      <p className="text-[11px] font-mono opacity-60 mt-0.5">{domain}</p>
      <p aria-label={`Your ${label} link`} title={entry.url} className="mt-3 rounded-md border border-[#20282c]/10 bg-white px-2.5 py-2 text-xs font-mono break-all">
        {displayUrl(entry.url)}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <CopyLinkButton label={label} url={entry.url} />
      </div>
      <div className="mt-4 border-t border-[#20282c]/10 pt-4">
        {entry.clicks || entry.orders ? (
          <dl aria-label={`${label} link clicks and orders`} className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {WINDOWS.map((w) => (
              <div key={w.key} data-window={w.key} className="rounded-md bg-[#f3f5f5] px-3 py-2.5 min-w-0">
                <dt className="text-[10px] uppercase tracking-[0.14em] opacity-70 whitespace-nowrap">{w.label}</dt>
                {entry.clicks ? (
                  <dd className="mt-1 flex items-baseline gap-1.5">
                    <span className="text-xl font-mono font-medium" data-window={w.key} data-measure="clicks">
                      {n(entry.clicks[w.key])}
                    </span>{" "}
                    <span className="text-xs opacity-70">{entry.clicks[w.key] === 1 ? "click" : "clicks"}</span>
                  </dd>
                ) : null}
                {entry.orders ? (
                  <dd className="mt-0.5 text-xs">
                    <span className="font-mono" data-window={w.key} data-measure="orders">
                      {n(entry.orders[w.key])}
                    </span>{" "}
                    <span className="opacity-70">{entry.orders[w.key] === 1 ? "order" : "orders"}</span>
                  </dd>
                ) : null}
              </div>
            ))}
          </dl>
        ) : null}
        {missing.length ? (
          <p className="mt-2 text-xs opacity-70" data-unavailable="true" data-measure={missing.join(" ").toLowerCase()}>
            {missing.length === 2 ? "Clicks and orders are" : `${missing[0]} are`} not available right now.
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function LinkClicksCard() {
  const [data, setData] = useState<Payload | null | "unavailable">(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/affiliates/link-clicks", { credentials: "include", cache: "no-store", signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const body = (await r.json()) as Record<string, unknown>;
        const payload: Payload = {
          timeZone: typeof body.timeZone === "string" ? body.timeZone : "America/New_York",
          today: typeof body.today === "string" ? body.today : "",
          health: asEntry(body.health),
          daily: asEntry(body.daily),
        };
        if (!controller.signal.aborted) setData(payload.health || payload.daily ? payload : "unavailable");
      })
      .catch(() => {
        if (!controller.signal.aborted) setData("unavailable");
      });
    return () => controller.abort();
  }, []);

  return (
    <section aria-label="Your links" data-testid="link-clicks-card" className="glass-surface rounded-lg p-5 mb-8">
      <p className="text-xs uppercase tracking-widest">Your links</p>
      <p className="text-sm mt-2">Share a link: your code is applied automatically. Below each link, how many people opened it and how many orders used that code.</p>
      {data === null ? (
        <p role="status" className="text-sm opacity-70 mt-3">
          Loading clicks…
        </p>
      ) : data === "unavailable" ? (
        <p role="status" className="text-sm opacity-70 mt-3">
          Clicks are not available right now.
        </p>
      ) : (
        <div className="mt-4 space-y-3">
          {data.health ? <LinkStats link="health" entry={data.health} testId="link-clicks-health" /> : null}
          {data.daily ? (
            <LinkStats link="daily" entry={data.daily} testId="link-clicks-daily" />
          ) : (
            <p className="text-xs opacity-70" data-testid="link-clicks-daily-pending">
              Your Supplements &amp; Skincare link appears once your supplements code is confirmed.
            </p>
          )}
          <p className="text-[11px] opacity-60 pt-1">
            Days are {data.timeZone === "America/New_York" ? "New York time" : data.timeZone}. Repeat clicks from the same browser within 30 minutes and link previews are not counted. Orders are orders that used that store&apos;s code.
          </p>
        </div>
      )}
    </section>
  );
}
