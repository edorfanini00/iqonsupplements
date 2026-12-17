"use client";
/**
 * Daily share-link clicks (bars) with the conversion (orders per click, line
 * on the right axis) for the last 7 / 30 / 90 New York days, per link
 * ("Peptides", "Supplements & Skincare") or both combined (T37). Plain SVG,
 * no chart library; the width follows the container so it reads at 390px.
 * Same component as IQON Health's components/affiliates/shared/ClickTrendChart.tsx
 * in this portal's palette; the data is Health's relayed payload. Honest by
 * construction (owner, 2026-12-16): the series never reaches before link
 * tracking began (Dec 16, 2026), counts are exact ("1 click"), orders are
 * "orders with code", a day has a conversion point only from 20 clicks and
 * never above 100%, and a ledger that did not answer hides the line instead
 * of drawing zeros.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { LINK_LABELS } from "@/lib/affiliate-link-clicks";
import {
  clicksText,
  CONVERSION_MIN_CLICKS,
  CONVERSION_NOT_ENOUGH,
  DEFAULT_TREND_RANGE,
  formatDay,
  ordersText,
  rangeSummary,
  TREND_RANGES,
  trackingStartedText,
  type TrendPoint,
  type TrendRange,
  type TrendSeries,
} from "@/lib/affiliate-link-trends";

export type { TrendSeries } from "@/lib/affiliate-link-trends";
export type LinkChoice = "combined" | "health" | "daily";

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
            // The focus ring is drawn inside the button (negative outline offset) so the scrolling pill never clips it.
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

const PAD = { top: 12, right: 44, bottom: 26, left: 36 };
const HEIGHT = 200;
const BAR = "#20282c";
const LINE = "#64717a";
const GRID = "#20282c";
const TEXT = "#64717a";

/** Steps for a count axis: a 2.5 step would put "12.5" clicks on a gridline, so counts use 1, 2, 5 only. */
export const COUNT_STEPS: readonly number[] = [1, 2, 5, 10];
const PERCENT_STEPS: readonly number[] = [1, 2, 2.5, 5, 10];

/** Smallest "nice" ceiling (a step times a power of ten) at or above `max`, never below `floor`. */
export function niceMax(max: number, floor: number, steps: readonly number[] = PERCENT_STEPS): number {
  if (!(max > floor)) return floor;
  const power = 10 ** Math.floor(Math.log10(max));
  for (const m of steps) if (m * power >= max) return m * power;
  return 10 * power;
}

/** Indices of the x labels that fit: about one per 56px, always the last day, the first when it does not crowd the next label. */
export function pickLabelIndices(count: number, plotWidth: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [0];
  const maxLabels = Math.max(2, Math.floor(plotWidth / 56));
  const step = Math.max(1, Math.ceil((count - 1) / (maxLabels - 1)));
  const picked: number[] = [];
  for (let i = count - 1; i >= 0; i -= step) picked.unshift(i);
  if (picked[0] !== 0 && picked[0] >= step * 0.6) picked.unshift(0);
  else if (picked[0] !== 0) picked[0] = 0;
  return picked;
}

const pct = (n: number) => `${n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

/** "Fri, Dec 18: 24 clicks, 2 orders with code, conversion 8.3%" (or "conversion: Not enough clicks yet"). Counts exact. */
export function readoutText(p: TrendPoint, ordersAvailable: boolean): string {
  const day = formatDay(p.day, { weekday: "short", month: "short", day: "numeric" });
  if (!ordersAvailable) return `${day}: ${clicksText(p.clicks)}`;
  const conversion = p.conversion === null ? `conversion: ${CONVERSION_NOT_ENOUGH}` : `conversion ${pct(p.conversion)}`;
  return `${day}: ${clicksText(p.clicks)}, ${ordersText(p.orders)}, ${conversion}`;
}

/** "Last 30 days: 143 clicks, 9 orders with code, conversion 6.3%." for the whole range shown. */
export function summaryText(series: readonly TrendPoint[], rangeLabel: string, ordersAvailable: boolean): string {
  const totals = rangeSummary(series);
  if (!ordersAvailable) return `Last ${rangeLabel}: ${clicksText(totals.clicks)}.`;
  const conversion = totals.conversion === null ? `conversion: ${CONVERSION_NOT_ENOUGH}` : `conversion ${totals.conversion}`;
  return `Last ${rangeLabel}: ${clicksText(totals.clicks)}, ${ordersText(totals.orders)}, ${conversion}.`;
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
  const link = !hasDaily ? "health" : (controlledLink ?? ownLink);
  const setLink = onLinkChange ?? setOwnLink;
  const id = useId().replace(/:/g, "");
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // The hovered day is remembered with the series it belongs to, so switching link or range drops it without an effect.
  const seriesKey = `${link}:${range}`;
  const [hovered, setHovered] = useState<{ key: string; index: number | null } | null>(null);
  const hover = hovered && hovered.key === seriesKey ? hovered.index : null;
  const setHover = (index: number | null) => setHovered({ key: seriesKey, index });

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

  const series = useMemo(() => {
    if (!trend) return [];
    const all = link === "health" ? trend.health : link === "daily" ? (trend.daily ?? []) : trend.combined;
    return all.slice(-range);
  }, [trend, link, range]);

  const chartWidth = width || 640;
  const plotW = Math.max(40, chartWidth - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const n = series.length;
  const slot = n > 0 ? plotW / n : plotW;
  const barW = Math.max(2, Math.min(28, slot * 0.64));
  const maxClicks = niceMax(Math.max(0, ...series.map((p) => p.clicks)), 4, COUNT_STEPS);
  const showLine = !!trend?.ordersAvailable;
  const maxConv = niceMax(Math.max(0, ...series.map((p) => p.conversion ?? 0)), 10);
  const x = (i: number) => PAD.left + slot * i + slot / 2;
  const yClicks = (v: number) => PAD.top + plotH - (v / maxClicks) * plotH;
  const yConv = (v: number) => PAD.top + plotH - (v / maxConv) * plotH;
  const labelIdx = pickLabelIndices(n, plotW);
  const yTicks = [0, 0.5, 1].map((f) => f * maxClicks);
  const convTicks = [0, 0.5, 1].map((f) => f * maxConv);

  // Conversion line: one path per run of days with a rate; a lone day is a dot.
  const linePaths: string[] = [];
  const dots: { cx: number; cy: number }[] = [];
  if (showLine) {
    let run: string[] = [];
    let runStart = -1;
    series.forEach((p, i) => {
      if (p.conversion === null) {
        if (run.length === 1) dots.push({ cx: x(runStart), cy: yConv(series[runStart].conversion ?? 0) });
        else if (run.length > 1) linePaths.push(run.join(" "));
        run = [];
        return;
      }
      if (run.length === 0) runStart = i;
      run.push(`${run.length === 0 ? "M" : "L"}${x(i).toFixed(1)},${yConv(p.conversion).toFixed(1)}`);
    });
    if (run.length === 1) dots.push({ cx: x(runStart), cy: yConv(series[runStart].conversion ?? 0) });
    else if (run.length > 1) linePaths.push(run.join(" "));
  }

  const active = hover !== null && series[hover] ? series[hover] : (series[n - 1] ?? null);
  const totalClicks = series.reduce((s, p) => s + p.clicks, 0);
  const shortRange = trend && n < range;
  const label = TREND_RANGES.find((r) => r.days === range)?.label ?? `${range} days`;
  const summary = summaryText(series, label, showLine);
  const started = trackingStartedText(trend?.trackingStarted);

  function pointerIndex(e: React.PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || n === 0) return null;
    const px = ((e.clientX - rect.left) / rect.width) * chartWidth - PAD.left;
    const i = Math.floor(px / slot);
    return i < 0 || i >= n ? null : i;
  }

  return (
    <div data-testid={testId} data-range={range} data-link={link}>
      <div className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <RangeSelector value={range} onChange={setRange} />
        <LinkSelector value={link} onChange={setLink} hasDaily={hasDaily} />
      </div>
      {trend === undefined ? (
        <p role="status" className="mt-5 text-xs leading-5 text-[#64717a]">Loading the trend…</p>
      ) : trend === null ? (
        <p className="mt-5 text-xs leading-5 text-[#64717a]" data-unavailable="true">The trend is not available right now.</p>
      ) : n === 0 ? (
        <p className="mt-5 text-xs leading-5 text-[#64717a]">{started}. The first day shows here tomorrow.</p>
      ) : (
        <>
          <p className="mt-4 text-sm leading-5 text-[#20282c]" data-testid={`${testId}-summary`}>
            {summary}
          </p>
          <div ref={containerRef} className="mt-3 w-full">
            <svg
              viewBox={`0 0 ${chartWidth} ${HEIGHT}`}
              width="100%"
              height={HEIGHT}
              role="img"
              aria-labelledby={`${id}-title`}
              className="block select-none"
              onPointerMove={(e) => setHover(pointerIndex(e))}
              onPointerDown={(e) => setHover(pointerIndex(e))}
              onPointerLeave={() => setHover(null)}
            >
              <title id={`${id}-title`}>{summary}</title>
              {yTicks.map((t) => (
                <g key={`y-${t}`}>
                  <line x1={PAD.left} x2={PAD.left + plotW} y1={yClicks(t)} y2={yClicks(t)} stroke={GRID} strokeOpacity={0.08} />
                  <text x={PAD.left - 6} y={yClicks(t) + 3} fontSize={10} textAnchor="end" fill={TEXT} className="tabular-nums">
                    {t.toLocaleString("en-US")}
                  </text>
                </g>
              ))}
              {showLine
                ? convTicks.map((t) => (
                    <text key={`c-${t}`} x={PAD.left + plotW + 6} y={yConv(t) + 3} fontSize={10} textAnchor="start" fill={TEXT} className="tabular-nums">
                      {pct(t)}
                    </text>
                  ))
                : null}
              {series.map((p, i) => {
                const h = Math.max(0, yClicks(0) - yClicks(p.clicks));
                return (
                  <rect
                    key={p.day}
                    data-day={p.day}
                    data-clicks={p.clicks}
                    x={x(i) - barW / 2}
                    y={yClicks(0) - h}
                    width={barW}
                    height={h}
                    rx={Math.min(2, barW / 2)}
                    fill={BAR}
                    fillOpacity={hover === null || hover === i ? 0.85 : 0.35}
                  />
                );
              })}
              {linePaths.map((d, i) => (
                <path key={i} d={d} fill="none" stroke={LINE} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
              ))}
              {dots.map((d, i) => (
                <circle key={i} cx={d.cx} cy={d.cy} r={2.5} fill={LINE} />
              ))}
              {hover !== null && series[hover] ? (
                <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + plotH} stroke={GRID} strokeOpacity={0.3} strokeDasharray="2 3" />
              ) : null}
              {labelIdx.map((i) => (
                <text
                  key={`x-${i}`}
                  x={x(i)}
                  y={HEIGHT - 8}
                  fontSize={10}
                  textAnchor={i === 0 && n > 1 ? "start" : i === n - 1 && n > 1 ? "end" : "middle"}
                  fill={TEXT}
                >
                  {formatDay(series[i].day, { month: "short", day: "numeric" })}
                </text>
              ))}
            </svg>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-5 text-[#64717a]">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: BAR, opacity: 0.85 }} />
              Clicks
            </span>
            {showLine ? (
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="inline-block h-0.5 w-4 rounded" style={{ background: LINE }} />
                Conversion
              </span>
            ) : null}
            {active ? (
              <span className="min-w-0 basis-full text-[#20282c] sm:basis-auto sm:ml-auto" data-testid={`${testId}-readout`} aria-live="polite">
                {readoutText(active, showLine)}
              </span>
            ) : null}
          </div>
          {!showLine ? (
            <p className="mt-2 text-xs leading-5 text-[#64717a]">Orders are not available right now, so conversion is not drawn.</p>
          ) : (
            <p className="mt-2 text-xs leading-5 text-[#64717a]">
              The conversion line is drawn for days with at least {CONVERSION_MIN_CLICKS} clicks and no more orders than clicks. Orders with code include codes typed at checkout.
            </p>
          )}
          {shortRange ? (
            <p className="mt-2 text-xs leading-5 text-[#64717a]" data-testid={`${testId}-since`}>
              {started}, so the last {label} show {plural(n, "day")}.
            </p>
          ) : null}
          {totalClicks === 0 ? <p className="mt-2 text-xs leading-5 text-[#64717a]">No clicks in this range yet.</p> : null}
        </>
      )}
    </div>
  );
}
