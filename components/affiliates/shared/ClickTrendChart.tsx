"use client";
/**
 * Same component as IQON Health's components/affiliates/shared/ClickTrendChart.tsx
 * in the Daily palette, fed by the relayed payload (lib/affiliate-link-trends.ts).
 * Share-link clicks per New York day for the last 7 / 30 / 90 days, per link
 * ("Peptides", "Supplements & Skincare") or both combined (T37), in the
 * analytics look the owner asked for on Dec 16, 2026 (T41): the headline
 * total for the range with its change against the same number of days
 * before, then a smooth area in the brand ink with a soft gradient, a
 * Clicks / Conversion tab instead of a second axis, three faint gridlines with
 * inline labels, start / middle / end dates only, a crosshair with a floating
 * card on hover, tap or arrow keys, and a reveal that respects
 * prefers-reduced-motion. Plain SVG, no chart library; the width follows the
 * container so it reads at 390px.
 * Honest by construction (owner, 2026-12-16): the series never reaches before
 * link tracking began (Dec 16, 2026), counts are exact ("1 click"), orders
 * are "orders with code", every day with a click has a conversion point
 * (orders divided by unique clicks, no cap), a ledger that did not answer hides the Conversion tab
 * instead of drawing zeros, and the change line only compares against days
 * that were fully tracked.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { LINK_LABELS } from "@/lib/affiliate-link-clicks";
import {
  changeText,
  clicksText,
  CONVERSION_DEFINITION,
  CONVERSION_NO_CLICKS,
  DEFAULT_TREND_RANGE,
  formatDay,
  ordersText,
  percentChange,
  rangeSummary,
  signupsText,
  TREND_RANGES,
  trackingStartedText,
  type TrendPoint,
  type TrendRange,
  type TrendSeries,
} from "@/lib/affiliate-link-trends";

export type { TrendSeries } from "@/lib/affiliate-link-trends";
export type LinkChoice = "combined" | "health" | "daily";
export type TrendMetric = "clicks" | "conversion";

/** Which link the chart or the tiles show: both combined, or one of the two links. */
export function LinkSelector({
  value,
  onChange,
  hasDaily,
  label = "Link",
}: {
  value: LinkChoice;
  onChange: (next: LinkChoice) => void;
  hasDaily: boolean;
  label?: string;
}) {
  const choices: { key: LinkChoice; label: string }[] = hasDaily
    ? [
        { key: "combined", label: "Both links" },
        { key: "health", label: LINK_LABELS.health.label },
        { key: "daily", label: LINK_LABELS.daily.label },
      ]
    : [{ key: "health", label: LINK_LABELS.health.label }];
  if (choices.length < 2) return null;
  return <Segmented label={label} value={value} onChange={onChange} choices={choices} testId="link-selector" />;
}

export function RangeSelector({ value, onChange }: { value: TrendRange; onChange: (next: TrendRange) => void }) {
  return (
    <Segmented
      label="Range"
      value={value}
      onChange={onChange}
      choices={TREND_RANGES.map((r) => ({ key: r.days, label: r.label }))}
      testId="trend-range"
    />
  );
}

function Segmented<K extends string | number>({
  label,
  value,
  onChange,
  choices,
  testId,
}: {
  label: string;
  value: K;
  onChange: (next: K) => void;
  choices: { key: K; label: string }[];
  testId: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      data-testid={testId}
      className="inline-flex max-w-full flex-nowrap gap-1 overflow-x-auto rounded-full bg-[#20282c]/[0.06] p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {choices.map((c) => {
        const active = c.key === value;
        return (
          <button
            key={String(c.key)}
            type="button"
            aria-pressed={active}
            data-choice={String(c.key)}
            onClick={() => onChange(c.key)}
            // The ring is drawn inside the button (negative offset): the pill clips anything outside it (overflow-x-auto).
            className={`shrink-0 rounded-full px-1.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 sm:px-3.5 ${
              active ? "bg-[#20282c] text-white focus-visible:outline-white" : "text-[#64717a] hover:text-[#20282c] focus-visible:outline-[#20282c]"
            }`}
          >
            {c.label}
          </button>
        );
      })}
    </div>
  );
}

/** Clicks / Conversion: the measure the curve draws. Tabs, not a second axis. */
function MetricTabs({ value, onChange, testId }: { value: TrendMetric; onChange: (next: TrendMetric) => void; testId: string }) {
  const tabs: { key: TrendMetric; label: string }[] = [
    { key: "clicks", label: "Clicks" },
    { key: "conversion", label: "Conversion" },
  ];
  return (
    <div role="group" aria-label="Measure" data-testid={testId} className="flex items-center gap-4">
      {tabs.map((t) => {
        const active = t.key === value;
        return (
          <button
            key={t.key}
            type="button"
            aria-pressed={active}
            data-metric={t.key}
            onClick={() => onChange(t.key)}
            className={`border-b-2 pb-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#20282c] ${
              active ? "border-[#20282c] text-[#20282c]" : "border-transparent text-[#64717a] hover:text-[#20282c]"
            }`}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

const PAD = { top: 10, right: 6, bottom: 22 };
/** Left pad sized from the widest gridline label ("10.0%" is wider than "100") so no label is cut at the edge. */
const padLeftFor = (widestLabel: string) => 10 + Math.max(3, widestLabel.length) * 6;
const HEIGHT = 196;
const ACCENT = "#20282c";
const GRID = "#20282c";
const TEXT = "#64717a";

/** Steps for a count axis: a 2.5 step would put "12.5" clicks on a gridline, so counts use 1, 2, 5 only. */
export const COUNT_STEPS: readonly number[] = [1, 2, 5, 10];
const PERCENT_STEPS: readonly number[] = [1, 2, 2.5, 5, 10];

/** Smallest "nice" ceiling (a step times a power of ten) at or above `max`, never below `floor`. */
export function niceMax(max: number, floor: number, steps: readonly number[] = PERCENT_STEPS): number {
  if (!(max > floor)) return floor;
  const target = max;
  const power = 10 ** Math.floor(Math.log10(target));
  for (const m of steps) if (m * power >= target) return m * power;
  return 10 * power;
}

/** The x labels: the first, the middle and the last day only (one for a single day, two for two). */
export function axisLabelIndices(count: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [0];
  if (count === 2) return [0, 1];
  return [0, Math.floor((count - 1) / 2), count - 1];
}

const f1 = (n: number) => n.toFixed(1);

/**
 * A smooth curve through the points that never overshoots them (the monotone
 * cubic interpolation d3's curveMonotoneX uses): a run of zero days stays flat
 * on the baseline and a peak is never drawn higher than its day. "M" path for
 * one point, cubic Beziers between the rest.
 */
export function monotonePath(points: readonly { x: number; y: number }[]): string {
  const n = points.length;
  if (n === 0) return "";
  if (n === 1) return `M${f1(points[0].x)},${f1(points[0].y)}`;
  const sign = (v: number) => (v < 0 ? -1 : v > 0 ? 1 : 0);
  const secant = (i: number) => (points[i + 1].y - points[i].y) / (points[i + 1].x - points[i].x || 1);
  const slopes: number[] = new Array(n);
  for (let i = 1; i < n - 1; i++) {
    const h0 = points[i].x - points[i - 1].x;
    const h1 = points[i + 1].x - points[i].x;
    const s0 = secant(i - 1);
    const s1 = secant(i);
    const p = (s0 * h1 + s1 * h0) / (h0 + h1 || 1);
    slopes[i] = (sign(s0) + sign(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p)) || 0;
  }
  slopes[0] = n > 2 ? (3 * secant(0) - slopes[1]) / 2 : secant(0);
  slopes[n - 1] = n > 2 ? (3 * secant(n - 2) - slopes[n - 2]) / 2 : secant(n - 2);
  let d = `M${f1(points[0].x)},${f1(points[0].y)}`;
  for (let i = 0; i < n - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = (b.x - a.x) / 3;
    d += ` C${f1(a.x + dx)},${f1(a.y + dx * slopes[i])} ${f1(b.x - dx)},${f1(b.y - dx * slopes[i + 1])} ${f1(b.x)},${f1(b.y)}`;
  }
  return d;
}

const pct = (n: number) => `${n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** "Fri, Dec 18: 24 clicks, 2 orders with code, conversion 8.3%" (or "conversion: No clicks yet"). Counts exact. */
export function readoutText(p: TrendPoint, ordersAvailable: boolean, signupsAvailable = true): string {
  const day = formatDay(p.day, { weekday: "short", month: "short", day: "numeric" });
  // Sign ups (T42) ride along as a count when the payload carries them; the drawing is unchanged.
  // When the sign up table did not answer the count is left out: never a fake 0 (the cards say "Not available").
  const signups = p.signups === undefined || !signupsAvailable ? "" : `, ${signupsText(p.signups)}`;
  if (!ordersAvailable) return `${day}: ${clicksText(p.clicks)}${signups}`;
  const conversion = p.conversion === null ? `conversion: ${CONVERSION_NO_CLICKS}` : `conversion ${pct(p.conversion)}`;
  return `${day}: ${clicksText(p.clicks)}${signups}, ${ordersText(p.orders)}, ${conversion}`;
}

/** "Last 30 days: 143 clicks, 4 sign ups, 9 orders with code, conversion 6.3%." for the whole range shown. */
export function summaryText(series: readonly TrendPoint[], rangeLabel: string, ordersAvailable: boolean, signupsAvailable = true): string {
  const totals = rangeSummary(series);
  const signups = totals.signups === null || !signupsAvailable ? "" : `, ${signupsText(totals.signups)}`;
  if (!ordersAvailable) return `Last ${rangeLabel}: ${clicksText(totals.clicks)}${signups}.`;
  const conversion = totals.conversion === null ? `conversion: ${CONVERSION_NO_CLICKS}` : `conversion ${totals.conversion}`;
  return `Last ${rangeLabel}: ${clicksText(totals.clicks)}${signups}, ${ordersText(totals.orders)}, ${conversion}.`;
}

/**
 * The small line under the headline: the change against the same number of
 * days right before the range, only when every one of those days was tracked
 * (`previous` has the full length). Clicks compare as a percent ("Up 12.0% vs
 * the 30 days before, 128 clicks"); the conversion compares in points of the
 * one-decimal rates shown ("Down 0.6 pts vs the 30 days before, 2.7%"). A
 * previous range without clicks says so in words; null when
 * there is no full earlier range in the payload yet.
 */
export function headlineDelta(metric: TrendMetric, series: readonly TrendPoint[], previous: readonly TrendPoint[], rangeLabel: string): string | null {
  if (previous.length === 0 || previous.length < series.length) return `No earlier ${rangeLabel} to compare yet`;
  const cur = rangeSummary(series);
  const prev = rangeSummary(previous);
  if (metric === "clicks") {
    const change = percentChange(cur.clicks, prev.clicks);
    if (change === null) return `No clicks in the ${rangeLabel} before`;
    return `${changeText(change)} vs the ${rangeLabel} before, ${clicksText(prev.clicks)}`;
  }
  if (cur.conversion === null) return null;
  if (prev.conversion === null) return `No clicks in the ${rangeLabel} before`;
  // Rates can pass 100% with a thousands separator ("3,200.0%"), so the comma goes before parsing.
  const rate = (text: string) => parseFloat(text.replace(/,/g, ""));
  const points = round1(rate(cur.conversion) - rate(prev.conversion));
  return `${changeText(points, "points")} vs the ${rangeLabel} before, ${prev.conversion}`;
}

export function ClickTrendChart({
  trend,
  hasDaily,
  testId = "click-trend",
  link: controlledLink,
  onLinkChange,
}: {
  /** undefined while loading, null when the counters could not be read. */
  trend: TrendSeries | null | undefined;
  hasDaily: boolean;
  testId?: string;
  /** Optional: let the parent own the link choice (shared with the month over month tiles). */
  link?: LinkChoice;
  onLinkChange?: (next: LinkChoice) => void;
}) {
  const [range, setRange] = useState<TrendRange>(DEFAULT_TREND_RANGE);
  const [ownLink, setOwnLink] = useState<LinkChoice>("combined");
  const [chosenMetric, setChosenMetric] = useState<TrendMetric>("clicks");
  const link = !hasDaily ? "health" : (controlledLink ?? ownLink);
  const setLink = onLinkChange ?? setOwnLink;
  const showLine = !!trend?.ordersAvailable;
  // Sign ups (T42): an older payload has no flag and no sign ups; an explicit false means the table did not answer.
  const showSignups = trend?.signupsAvailable !== false;
  const metric: TrendMetric = showLine ? chosenMetric : "clicks";
  const id = useId().replace(/:/g, "");
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // The hovered day is remembered with the series it belongs to, so switching link or range drops it without an effect.
  const seriesKey = `${link}:${range}`;
  const [hovered, setHovered] = useState<{ key: string; index: number | null } | null>(null);
  const hover = hovered && hovered.key === seriesKey ? hovered.index : null;
  const setHover = (index: number | null) => setHovered({ key: seriesKey, index });
  // The curve is revealed left to right after the frame that drew it at zero width (see the clipPath below).
  const revealKey = `${seriesKey}:${metric}`;
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const revealed = revealedKey === revealKey;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next > 0) setWidth(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    // One frame after the zero-width paint (a timer where no frame callback exists), so the width transition runs.
    if (typeof requestAnimationFrame !== "function") {
      const timer = setTimeout(() => setRevealedKey(revealKey), 0);
      return () => clearTimeout(timer);
    }
    const frame = requestAnimationFrame(() => setRevealedKey(revealKey));
    return () => cancelAnimationFrame(frame);
  }, [revealKey]);

  const all = useMemo(() => {
    if (!trend) return [];
    return link === "health" ? trend.health : link === "daily" ? (trend.daily ?? []) : trend.combined;
  }, [trend, link]);
  const series = useMemo(() => all.slice(-range), [all, range]);
  const previous = useMemo(() => all.slice(-2 * range, -range), [all, range]);

  const chartWidth = width || 640;
  const n = series.length;
  const value = (p: TrendPoint): number | null => (metric === "clicks" ? p.clicks : p.conversion);
  const values = series.map(value);
  const maxValue = Math.max(0, ...values.map((v) => v ?? 0));
  const yMax = metric === "clicks" ? niceMax(maxValue, 4, COUNT_STEPS) : niceMax(maxValue, 10);
  const y = (v: number) => baseY - (v / yMax) * plotH;
  const labelIdx = axisLabelIndices(n);
  const formatTick = (v: number) => (metric === "clicks" ? v.toLocaleString("en-US") : pct(v));
  const padLeft = padLeftFor(formatTick(yMax));
  const plotW = Math.max(40, chartWidth - padLeft - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const baseY = PAD.top + plotH;
  const x = (i: number) => (n > 1 ? padLeft + (plotW * i) / (n - 1) : padLeft + plotW / 2);

  // One curve per run of days with a value (clicks always, conversion on every day with a click); a lone day is a dot.
  const runs: { x: number; y: number }[][] = [];
  const dots: { cx: number; cy: number }[] = [];
  let run: { x: number; y: number }[] = [];
  const closeRun = () => {
    if (run.length === 1) dots.push({ cx: run[0].x, cy: run[0].y });
    else if (run.length > 1) runs.push(run);
    run = [];
  };
  values.forEach((v, i) => {
    if (v === null) closeRun();
    else run.push({ x: x(i), y: y(v) });
  });
  closeRun();

  const active = hover !== null && series[hover] ? series[hover] : null;
  const totals = rangeSummary(series);
  const totalClicks = totals.clicks;
  const shortRange = trend && n < range;
  const label = TREND_RANGES.find((r) => r.days === range)?.label ?? `${range} days`;
  const summary = summaryText(series, label, showLine, showSignups);
  const empty = n === 0 || totalClicks === 0;
  const drawn = runs.length > 0 || dots.length > 0;
  // Conversion exists for every day with a click (IQON Health), so an empty Conversion plot means no clicks in the range.
  const emptyText = empty ? (metric === "conversion" ? "No clicks in this range yet" : "First clicks will show here") : !drawn ? "No clicks in this range yet" : null;
  const delta = trend && n > 0 ? headlineDelta(metric, series, previous, label) : null;
  const headline = metric === "clicks" ? totalClicks.toLocaleString("en-US") : (totals.conversion ?? CONVERSION_NO_CLICKS);
  const headlineIsSentence = !/\d/.test(headline);

  function nearestIndex(e: React.PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || n === 0) return null;
    const px = ((e.clientX - rect.left) / rect.width) * chartWidth - padLeft;
    if (n === 1) return 0;
    const i = Math.round((px / plotW) * (n - 1));
    return Math.max(0, Math.min(n - 1, i));
  }

  function onKeyDown(e: React.KeyboardEvent<SVGSVGElement>) {
    if (n === 0) return;
    const moves: Record<string, number | null> = {
      ArrowRight: Math.min(n - 1, (hover ?? -1) + 1),
      ArrowLeft: Math.max(0, (hover ?? n) - 1),
      Home: 0,
      End: n - 1,
      Escape: null,
    };
    if (!(e.key in moves)) return;
    e.preventDefault();
    setHover(moves[e.key]);
  }

  // The card floats over the hovered day and never leaves the chart's edges.
  const cardLeft = hover !== null ? Math.max(Math.min(110, chartWidth / 2), Math.min(chartWidth - Math.min(110, chartWidth / 2), x(hover))) : 0;
  const hoverValue = active ? value(active) : null;

  return (
    <div data-testid={testId} data-range={range} data-link={link} data-metric={metric}>
      <div className="flex flex-wrap items-center gap-2">
        <RangeSelector value={range} onChange={setRange} />
        <LinkSelector value={link} onChange={setLink} hasDaily={hasDaily} />
      </div>
      {trend === undefined ? (
        <p role="status" className="mt-5 text-xs leading-5 text-[#64717a]">Loading the trend…</p>
      ) : trend === null ? (
        <p className="mt-5 text-xs leading-5 text-[#64717a]" data-unavailable="true">The trend is not available right now.</p>
      ) : (
        <>
          <div className="mt-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <div className="min-w-0">
              <p className="text-xs leading-5 text-[#64717a]">{metric === "clicks" ? "Clicks" : "Conversion"}, last {label}</p>
              {headlineIsSentence ? (
                <p className="mt-1 text-sm font-medium leading-8 text-[#20282c]" data-testid={`${testId}-total`} data-sentence="true">
                  {headline}
                </p>
              ) : (
                <p className="mt-1 font-mono text-[28px] font-medium leading-8 tabular-nums text-[#20282c]" data-testid={`${testId}-total`}>
                  {headline}
                </p>
              )}
              {delta ? (
                <p className="mt-1 text-xs leading-5 text-[#64717a]" data-testid={`${testId}-delta`}>
                  {delta}
                </p>
              ) : null}
            </div>
            {showLine ? <MetricTabs value={metric} onChange={setChosenMetric} testId={`${testId}-metric`} /> : null}
          </div>
          <p className="sr-only" data-testid={`${testId}-summary`}>
            {summary}
          </p>
          <div ref={containerRef} className="relative mt-4 w-full">
            <svg
              viewBox={`0 0 ${chartWidth} ${HEIGHT}`}
              width="100%"
              height={HEIGHT}
              role="img"
              aria-labelledby={`${id}-title`}
              tabIndex={n > 0 ? 0 : -1}
              className="block touch-pan-y select-none rounded focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#20282c]"
              onPointerMove={(e) => {
                // Geometry wins when there is any (the day column rects below cover taps and tests without layout).
                const i = nearestIndex(e);
                if (i !== null) setHover(i);
              }}
              onPointerDown={(e) => {
                const i = nearestIndex(e);
                if (i !== null) setHover(i);
              }}
              onPointerLeave={(e) => {
                // A finger lifting off the chart keeps its card until the next tap; a mouse leaving clears it.
                if (e.pointerType !== "touch") setHover(null);
              }}
              onKeyDown={onKeyDown}
              onBlur={() => setHover(null)}
            >
              <title id={`${id}-title`}>{summary}</title>
              <defs>
                <linearGradient id={`${id}-fill`} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor={ACCENT} stopOpacity={0.16} />
                  <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
                </linearGradient>
                <clipPath id={`${id}-clip`}>
                  <rect
                    x={0}
                    y={0}
                    height={HEIGHT}
                    width={chartWidth}
                    className="transition-[width] duration-700 ease-out motion-reduce:transition-none"
                    style={{ width: revealed ? chartWidth : 0 }}
                  />
                </clipPath>
              </defs>
              {[1, 0.5].map((frac) => (
                <g key={`y-${frac}`}>
                  <line x1={padLeft} x2={padLeft + plotW} y1={y(frac * yMax)} y2={y(frac * yMax)} stroke={GRID} strokeOpacity={0.07} />
                  {!empty ? (
                    <text x={padLeft - 8} y={y(frac * yMax) + 3.5} fontSize={10} textAnchor="end" fill={TEXT} className="tabular-nums">
                      {formatTick(frac * yMax)}
                    </text>
                  ) : null}
                </g>
              ))}
              <line x1={padLeft} x2={padLeft + plotW} y1={baseY} y2={baseY} stroke={GRID} strokeOpacity={0.14} />
              {emptyText ? (
                <>
                  <line x1={padLeft} x2={padLeft + plotW} y1={baseY} y2={baseY} stroke={ACCENT} strokeWidth={2} strokeOpacity={0.35} strokeLinecap="round" data-baseline="flat" />
                  <text x={padLeft + plotW / 2} y={PAD.top + plotH / 2} fontSize={12} textAnchor="middle" fill={TEXT} data-testid={`${testId}-empty`}>
                    {emptyText}
                  </text>
                </>
              ) : (
                <g clipPath={`url(#${id}-clip)`} data-curve={metric}>
                  {runs.map((pts, i) => {
                    const line = monotonePath(pts);
                    return (
                      <g key={i}>
                        <path d={`${line} L${f1(pts[pts.length - 1].x)},${f1(baseY)} L${f1(pts[0].x)},${f1(baseY)} Z`} fill={`url(#${id}-fill)`} stroke="none" />
                        <path d={line} fill="none" stroke={ACCENT} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                      </g>
                    );
                  })}
                  {dots.map((d, i) => (
                    <circle key={i} cx={d.cx} cy={d.cy} r={3} fill={ACCENT} data-lone="true" />
                  ))}
                </g>
              )}
              {series.map((p, i) => {
                const left = i === 0 ? padLeft : (x(i - 1) + x(i)) / 2;
                const right = i === n - 1 ? padLeft + plotW : (x(i) + x(i + 1)) / 2;
                return (
                  <rect
                    key={p.day}
                    data-day={p.day}
                    data-clicks={p.clicks}
                    x={left}
                    y={PAD.top}
                    width={Math.max(1, right - left)}
                    height={plotH}
                    fill="transparent"
                    onPointerEnter={() => setHover(i)}
                    onPointerDown={() => setHover(i)}
                  />
                );
              })}
              {hover !== null && active ? (
                <>
                  <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={baseY} stroke={GRID} strokeOpacity={0.25} data-crosshair="true" />
                  {hoverValue !== null ? <circle cx={x(hover)} cy={y(hoverValue)} r={4} fill={ACCENT} stroke="#fff" strokeWidth={2} data-marker="true" /> : null}
                </>
              ) : null}
              {labelIdx.map((i) => (
                <text
                  key={`x-${i}`}
                  x={x(i)}
                  y={HEIGHT - 6}
                  fontSize={10}
                  textAnchor={i === 0 && n > 1 ? "start" : i === n - 1 && n > 1 ? "end" : "middle"}
                  fill={TEXT}
                >
                  {formatDay(series[i].day, { month: "short", day: "numeric" })}
                </text>
              ))}
            </svg>
            {active ? (
              <div
                data-testid={`${testId}-readout`}
                role="status"
                aria-live="polite"
                className="pointer-events-none absolute top-0 z-10 w-max max-w-[220px] -translate-x-1/2 rounded-lg border border-[#20282c]/10 bg-white px-3 py-2 text-xs leading-5 shadow-lg shadow-black/10"
                style={{ left: cardLeft }}
              >
                <span className="sr-only">{readoutText(active, showLine, showSignups)}</span>
                <div aria-hidden="true">
                  <p className="font-medium text-[#20282c]">{formatDay(active.day, { weekday: "short", month: "short", day: "numeric" })}</p>
                  <p className="tabular-nums text-[#20282c]">{clicksText(active.clicks)}</p>
                  {showLine ? <p className="tabular-nums text-[#64717a]">{ordersText(active.orders)}</p> : null}
                  {showLine ? (
                    <p className="tabular-nums text-[#64717a]">{active.conversion === null ? `Conversion: ${CONVERSION_NO_CLICKS}` : `Conversion ${pct(active.conversion)}`}</p>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
          {!showLine ? (
            <p className="mt-3 text-xs leading-5 text-[#64717a]">Orders are not available right now, so conversion is not drawn.</p>
          ) : metric === "conversion" ? (
            <p className="mt-3 text-xs leading-5 text-[#64717a]">
              {CONVERSION_DEFINITION} Orders with code include codes typed at checkout, so it can pass 100%.
            </p>
          ) : null}
          {n === 0 ? (
            <p className="mt-3 text-xs leading-5 text-[#64717a]" data-testid={`${testId}-since`}>
              {trackingStartedText(trend.trackingStarted)}. The first day shows here tomorrow.
            </p>
          ) : shortRange ? (
            <p className="mt-3 text-xs leading-5 text-[#64717a]" data-testid={`${testId}-since`}>
              {trackingStartedText(trend.trackingStarted)}, so the last {label} show {plural(n, "day")}.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
