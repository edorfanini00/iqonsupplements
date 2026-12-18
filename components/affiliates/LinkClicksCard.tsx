"use client";
/**
 * The affiliate's share links (owner steer 2 and 3, 2026-12-16): one period
 * switcher (Today / 7 days / 30 days / All time) drives a summary row (total
 * clicks and total orders across both links) and one card per link with the
 * same anatomy: label by what it sells (LINK_LABELS: "Peptides" for the
 * iqonhealth.com link, "Supplements & Skincare" for the iqondaily.com link),
 * the domain as muted text, the link in a truncating field with Copy, then
 * that link's clicks, sign ups (T42) and orders for the period, then one
 * conversion line and one sign up rate line.
 * IQON Health keeps the single counter store; this card reads it through the
 * relayed GET /api/affiliates/link-clicks. A measure that cannot be read says
 * "Not available" (never a made-up 0, never a dash). Three text sizes:
 * 28px numbers, 14px titles, 12px labels.
 * Below the cards (T37): the daily click trend with conversion for 7 / 30 /
 * 90 days and the month over month tiles, both computed by IQON Health and
 * carried in the same relayed payload (`trend`, `mom`); an older Health that
 * does not send them simply shows neither block.
 */
import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { PeriodStat, PeriodSwitcher } from "@/components/affiliates/shared/LinkClicksPeriod";
import { ClickTrendChart, LinkSelector, type LinkChoice } from "@/components/affiliates/shared/ClickTrendChart";
import { MomTiles } from "@/components/affiliates/shared/MomTiles";
import {
  conversionLabel,
  conversionPercent,
  DEFAULT_LINK_PERIOD,
  isWindowCounts,
  LINK_LABELS,
  LINK_TRACKING_START_LABEL,
  signupRateLabel,
  signupRatePercent,
  sumCounts,
  type LinkPeriod,
  type WindowCounts,
} from "@/lib/affiliate-link-clicks";
import { asMomSeries, asTrendSeries, type MomSeries, type TrendSeries } from "@/lib/affiliate-link-trends";

/** One link's counters; `signups` (T42) is undefined on an older Health payload and null when it could not be read. */
type LinkEntry = { code: string; url: string; clicks: WindowCounts | null; orders: WindowCounts | null; signups?: WindowCounts | null };
type Payload = {
  timeZone: string;
  today: string;
  health: LinkEntry | null;
  daily: LinkEntry | null;
  /** T37: undefined when Health did not send them (older payload), null when it said they are unavailable. */
  trend: TrendSeries | null | undefined;
  mom: MomSeries | null | undefined;
};

const asEntry = (v: unknown): LinkEntry | null => {
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  if (typeof e.code !== "string" || typeof e.url !== "string") return null;
  return {
    code: e.code,
    url: e.url,
    clicks: isWindowCounts(e.clicks) ? e.clicks : null,
    orders: isWindowCounts(e.orders) ? e.orders : null,
    signups: !("signups" in e) ? undefined : isWindowCounts(e.signups) ? e.signups : null,
  };
};

/** "iqonhealth.com/r/CODE": the code stays visible on a phone; Copy takes the full URL. */
const displayUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "");
// The domain yields to the code when the field is narrow (320): the prefix truncates, the code never does.
const displayParts = (url: string) => {
  const shown = displayUrl(url);
  const cut = shown.lastIndexOf("/") + 1;
  return { prefix: shown.slice(0, cut), code: shown.slice(cut) };
};

function LinkStats({ link, entry, testId, period }: { link: keyof typeof LINK_LABELS; entry: LinkEntry; testId: string; period: LinkPeriod }) {
  const { label, domain } = LINK_LABELS[link];
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state !== "copied") return;
    const id = window.setTimeout(() => setState("idle"), 2000);
    return () => window.clearTimeout(id);
  }, [state]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(entry.url);
      setState("copied");
    } catch {
      setState("failed");
    }
  }
  const clicks = entry.clicks ? entry.clicks[period] : null;
  const orders = entry.orders ? entry.orders[period] : null;
  const signups = entry.signups?.[period] ?? null;
  // The same read-out every link view shows (IQON Health rule): a percentage only from 20 clicks and never above 100%.
  const conversion = clicks === null || orders === null ? null : conversionPercent(clicks, orders);
  const signupRate = clicks === null || signups === null ? null : signupRatePercent(clicks, signups);
  return (
    <div data-testid={testId} className="flex min-w-0 flex-col rounded-lg border border-[#20282c]/10 bg-white/70 p-5 lg:p-6">
      <h3 className="text-sm font-medium leading-5 text-[#20282c]">{label}</h3>
      <p className="mt-1 text-xs leading-4 text-[#64717a]">{domain}</p>
      <div className="mt-5 flex items-center gap-3">
        <p aria-label={`Your ${label} link`} title={entry.url} className="flex min-w-0 flex-1 rounded-md border border-[#20282c]/10 bg-white px-3.5 py-2.5 font-mono text-xs leading-5 text-[#20282c]">
          <span className="min-w-0 truncate">{displayParts(entry.url).prefix}</span>
          <span className="shrink-0">{displayParts(entry.url).code}</span>
        </p>
        <button
          type="button"
          onClick={copy}
          aria-label={state === "copied" ? `${label} link copied` : `Copy ${label} link`}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#20282c] px-3 py-2.5 text-xs font-medium leading-5 text-white transition-colors hover:bg-[#20282c]/90 sm:px-4"
        >
          {state === "copied" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {/* On a phone the label yields its width to the link so the code stays readable; the icon and aria-label remain. */}
          {state === "copied" ? "Copied" : <span className="hidden sm:inline">Copy</span>}
        </button>
      </div>
      {state === "failed" ? (
        <div className="mt-3">
          <p role="alert" className="text-xs text-[#64717a]">Copy is blocked here. Select the full link below to copy it.</p>
          <input
            aria-label={`Your full ${label} link`}
            readOnly
            value={entry.url}
            autoFocus
            onFocus={(e) => e.target.select()}
            className="mt-2 w-full min-w-0 rounded-md border border-[#20282c]/10 bg-white px-3.5 py-2.5 font-mono text-xs text-[#20282c]"
          />
        </div>
      ) : null}
      <div className="mt-6 border-t border-[#20282c]/10 pt-5" data-testid={`${testId}-stats`} data-period={period}>
        <div className="grid grid-cols-3 gap-4">
          <PeriodStat label="Unique clicks" labelOne="Unique click" value={clicks} measure="clicks" />
          <PeriodStat label="Sign ups" labelOne="Sign up" value={signups} measure="signups" />
          <PeriodStat label="Orders with your code" labelOne="Order with your code" value={orders} measure="orders" />
        </div>
        <p className="mt-4 text-xs leading-4 text-[#64717a]" data-measure="conversion">
          {clicks === null || orders === null
            ? "Conversion is not available right now."
            : conversion === null
              ? `${conversionLabel(clicks, orders)} for a conversion rate.`
              : `Conversion ${conversion}`}
        </p>
        <p className="mt-1 text-xs leading-4 text-[#64717a]" data-measure="signup-rate">
          {clicks === null || signups === null
            ? "Sign up rate is not available right now."
            : signupRate === null
              ? `${signupRateLabel(clicks, signups)} for a sign up rate.`
              : `Sign up rate ${signupRate}`}
        </p>
      </div>
    </div>
  );
}

export function LinkClicksCard() {
  const [data, setData] = useState<Payload | null | "unavailable">(null);
  const [period, setPeriod] = useState<LinkPeriod>(DEFAULT_LINK_PERIOD);
  const [momLink, setMomLink] = useState<LinkChoice>("combined");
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
          trend: asTrendSeries(body.trend),
          mom: asMomSeries(body.mom),
        };
        if (!controller.signal.aborted) setData(payload.health || payload.daily ? payload : "unavailable");
      })
      .catch(() => {
        if (!controller.signal.aborted) setData("unavailable");
      });
    return () => controller.abort();
  }, []);

  const shown = data && data !== "unavailable" ? [data.health, data.daily].filter((e): e is LinkEntry => !!e) : [];
  const totalClicks = sumCounts(shown.map((e) => e.clicks), period);
  const totalOrders = sumCounts(shown.map((e) => e.orders), period);
  const totalSignups = sumCounts(shown.map((e) => e.signups ?? null), period);
  const both = data !== null && data !== "unavailable" && !!data.daily;

  return (
    <section aria-label="Your links" data-testid="link-clicks-card" className="glass-surface rounded-lg p-5 md:p-7 mb-8">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <h2 className="text-sm font-medium leading-5 text-[#20282c]">{both ? "Your links" : "Your link"}</h2>
          <p className="mt-1 text-sm leading-5 text-[#64717a]">
            {both ? "Anyone who shops through one of these links gets your code applied at checkout." : "Anyone who shops through this link gets your code applied at checkout."}
          </p>
        </div>
        <PeriodSwitcher value={period} onChange={setPeriod} className="lg:shrink-0" />
      </div>
      {data === null ? (
        <p role="status" className="mt-6 text-sm text-[#64717a]">
          Loading clicks…
        </p>
      ) : data === "unavailable" ? (
        <p role="status" className="mt-6 text-sm text-[#64717a]">
          Clicks are not available right now.
        </p>
      ) : (
        <>
          <div className="mt-6 grid grid-cols-3 gap-4 sm:flex sm:gap-12" data-testid="link-clicks-summary" data-period={period}>
            <PeriodStat label="Unique clicks" labelOne="Unique click" value={totalClicks} measure="clicks" testId="link-clicks-total-clicks" />
            <PeriodStat label="Sign ups" labelOne="Sign up" value={totalSignups} measure="signups" testId="link-clicks-total-signups" />
            <PeriodStat label="Orders with your code" labelOne="Order with your code" value={totalOrders} measure="orders" testId="link-clicks-total-orders" />
          </div>
          <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
            {data.health ? <LinkStats link="health" entry={data.health} testId="link-clicks-health" period={period} /> : null}
            {data.daily ? <LinkStats link="daily" entry={data.daily} testId="link-clicks-daily" period={period} /> : null}
          </div>
          {!data.daily ? (
            <p className="mt-4 text-xs leading-4 text-[#64717a]" data-testid="link-clicks-daily-pending">
              Your Supplements &amp; Skincare link appears once your supplements code is confirmed.
            </p>
          ) : null}
          <p className="mt-4 text-xs leading-4 text-[#64717a]" data-testid="link-clicks-note">
            {LINK_TRACKING_START_LABEL}, when link tracking started: all time means since then. Days are {data.timeZone === "America/New_York" ? "New York time" : data.timeZone}. A person counts once per hour per link, also from a private tab or an in-app browser; link previews are not counted. Sign ups are new accounts created after arriving through that link, counted once each. Orders are orders placed with that link&apos;s code since then. Conversion and sign up rate show from 20 clicks.
          </p>
          {data.trend !== undefined ? (
            <div className="mt-8 border-t border-[#20282c]/10 pt-6" data-testid="link-clicks-trend">
              <h3 className="text-sm font-medium leading-5 text-[#20282c]">Daily clicks</h3>
              <p className="mt-1 mb-4 text-xs leading-4 text-[#64717a]">Clicks per day. Switch to Conversion for orders per click.</p>
              <ClickTrendChart trend={data.trend} hasDaily={!!data.daily && !!data.trend?.daily} />
            </div>
          ) : null}
          {data.mom !== undefined ? (
            <div className="mt-8 border-t border-[#20282c]/10 pt-6" data-testid="link-clicks-mom">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <h3 className="text-sm font-medium leading-5 text-[#20282c]">Month over month</h3>
                  <p className="mt-1 text-xs leading-4 text-[#64717a]" data-testid="link-clicks-mom-caption">
                    {data.mom ? `${data.mom.caption}, New York time.` : "Month to date against the same days last month."}
                  </p>
                </div>
                <LinkSelector value={momLink} onChange={setMomLink} hasDaily={!!data.daily && !!data.mom?.daily} label="Month over month link" />
              </div>
              <div className="mt-5">
                <MomTiles mom={data.mom} link={data.daily && data.mom?.daily ? momLink : "health"} testId="link-clicks-mom-tiles" />
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
