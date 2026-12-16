"use client";
/**
 * Clicks on the affiliate's share links (IQON Health and IQON Daily) and the
 * orders that used each code, today / 7 days / 30 days / all time (New York
 * days). IQON Health keeps the single counter store; this card reads it through
 * the relayed GET /api/affiliates/link-clicks. A row that cannot be read says
 * "Not available" (never a made-up 0, never a dash).
 */
import { useEffect, useState } from "react";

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

function LinkStats({ label, entry, testId }: { label: string; entry: LinkEntry; testId: string }) {
  return (
    <div data-testid={testId} className="pt-4 first:pt-0">
      <p className="text-xs uppercase tracking-widest">{label}</p>
      <p className="text-xs font-mono opacity-70 mt-1 break-all">{entry.url}</p>
      <table className="w-full table-fixed text-left mt-2" aria-label={`${label} clicks and orders`}>
        <thead>
          <tr className="text-[10px] uppercase tracking-[0.12em] opacity-70">
            <th scope="col" className="w-[22%] pb-1 font-normal">
              <span className="sr-only">Measure</span>
            </th>
            {WINDOWS.map((w) => (
              <th key={w.key} scope="col" className="pb-1 font-normal text-right">
                {w.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="font-mono">
          {(["clicks", "orders"] as const).map((measure) => (
            <tr key={measure}>
              <th scope="row" className="py-0.5 text-[10px] uppercase tracking-[0.12em] font-normal opacity-70">
                {measure === "clicks" ? "Clicks" : "Orders"}
              </th>
              {entry[measure] ? (
                WINDOWS.map((w) => (
                  <td key={w.key} className={`py-0.5 text-right ${measure === "clicks" ? "text-base font-medium" : "text-sm"}`} data-window={w.key} data-measure={measure}>
                    {entry[measure]![w.key].toLocaleString("en-US")}
                  </td>
                ))
              ) : (
                <td colSpan={WINDOWS.length} className="py-0.5 text-right text-xs opacity-70" data-measure={measure} data-unavailable="true">
                  Not available
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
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
    <section aria-label="Link clicks" data-testid="link-clicks-card" className="glass-surface rounded-lg p-5 mb-8">
      <p className="text-xs uppercase tracking-widest">Link clicks</p>
      <p className="text-sm mt-2">How many people opened each of your links, and how many orders used that code.</p>
      {data === null ? (
        <p role="status" className="text-sm opacity-70 mt-3">
          Loading clicks…
        </p>
      ) : data === "unavailable" ? (
        <p role="status" className="text-sm opacity-70 mt-3">
          Clicks are not available right now.
        </p>
      ) : (
        <div className="mt-4 divide-y divide-current/10 space-y-4">
          {data.health ? <LinkStats label="IQON Health link" entry={data.health} testId="link-clicks-health" /> : null}
          {data.daily ? (
            <LinkStats label="IQON Daily link" entry={data.daily} testId="link-clicks-daily" />
          ) : (
            <p className="text-xs opacity-70 pt-4" data-testid="link-clicks-daily-pending">
              Your IQON Daily link appears once your supplements code is confirmed.
            </p>
          )}
          <p className="text-[11px] opacity-60 pt-3">
            Days are {data.timeZone === "America/New_York" ? "New York time" : data.timeZone}. Repeat clicks from the same browser within 30 minutes and link previews are not counted. Orders are orders that used that store&apos;s code.
          </p>
        </div>
      )}
    </section>
  );
}
