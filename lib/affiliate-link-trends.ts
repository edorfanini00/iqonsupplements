/**
 * Share-link trends and month over month figures on the IQON Daily portal
 * (T37, owner ask 2026-12-16). IQON Health computes everything (its
 * lib/affiliates/link-trends.ts and link-trends-payload.ts) and this portal
 * only reads the preformatted payload through the signed relay, so both
 * portals show the same words and never redo the math client side. What lives
 * here: the payload types and their shape checks, the shared labels and the
 * same honesty rules as Health (every link metric starts from zero at the
 * tracking start, exact counts, a conversion rate from the first click with
 * no cap). Pure: browser, Edge and Node safe.
 */

import { formatCount, LINK_TRACKING_START_DAY } from "@/lib/affiliate-link-clicks";

/*
 * The zero-start rules live in lib/affiliate-link-clicks.ts (T39, same values
 * as IQON Health): the day link tracking restarted from zero, the conversion
 * read-outs and the exact count formatter. Re-exported for one source.
 */
export { CONVERSION_DEFINITION, CONVERSION_NO_CLICKS, formatCount, LINK_TRACKING_START_DAY, MEASURE_UNAVAILABLE } from "@/lib/affiliate-link-clicks";
/** "1 click" / "12 clicks": the unit agrees with the exact count. */
export const clicksText = (n: number): string => `${formatCount(n)} ${n === 1 ? "click" : "clicks"}`;
/** "1 order with code" / "3 orders with code": code orders are never presented as link conversions. */
export const ordersText = (n: number): string => `${formatCount(n)} ${n === 1 ? "order" : "orders"} with code`;
/** "1 sign up" / "3 sign ups" (T42): new accounts created after arriving through the link, counted once each. */
export const signupsText = (n: number): string => `${formatCount(n)} ${n === 1 ? "sign up" : "sign ups"}`;

/**
 * Orders with code per unique click as a percentage, from the first click with no cap (IQON Health's rule): it can pass
 * 100 because orders with the code also come from people who typed it at checkout. Null only with no clicks.
 */
export function conversionRate(clicks: number, orders: number): number | null {
  if (!(clicks > 0) || !(orders >= 0)) return null;
  return (orders / clicks) * 100;
}

/** "9.1%" (or "3,200.0%") for a rate, or null with no clicks (the caller shows CONVERSION_NO_CLICKS). */
export function conversionText(clicks: number, orders: number): string | null {
  const rate = conversionRate(clicks, orders);
  return rate === null ? null : `${rate.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

export type TrendRange = 7 | 30 | 90;
export const TREND_RANGES: readonly { days: TrendRange; label: string }[] = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
];
export const DEFAULT_TREND_RANGE: TrendRange = 30;

/** "Dec 16, 2026" for a YYYY-MM-DD day (calendar date, no time zone shift). */
export function formatDay(day: string, options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" }): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
}

export const trackingStartedText = (startDay: string = LINK_TRACKING_START_DAY): string => `Tracking started ${formatDay(startDay)}`;

/** One day of the trend as Health sends it: exact clicks, orders with code and the conversion (null only on a day with no clicks). */
export interface TrendPoint {
  day: string;
  clicks: number;
  orders: number;
  conversion: number | null;
  /** Sign ups that day (T42); absent from an older Health. */
  signups?: number;
}

/** The chart's slice of the relayed payload (`trend`). */
export interface TrendSeries {
  days: string[];
  trackingStarted: string;
  ordersAvailable: boolean;
  /** False when Health could not read the sign up table (T42): the text then leaves sign ups out instead of showing 0. Absent from an older Health. */
  signupsAvailable?: boolean;
  health: TrendPoint[];
  daily: TrendPoint[] | null;
  combined: TrendPoint[];
}

/** Whole-range totals for the chart's summary line: exact counts and the range's conversion (or null: no clicks). */
export function rangeSummary(points: readonly TrendPoint[]): { clicks: number; orders: number; conversion: string | null; signups: number | null } {
  let clicks = 0;
  let orders = 0;
  let signups: number | null = 0;
  for (const p of points) {
    clicks += p.clicks;
    orders += p.orders;
    // A series from before sign ups were tracked has no sign up counts at all (T42): say nothing rather than 0.
    if (p.signups === undefined) signups = null;
    else if (signups !== null) signups += p.signups;
  }
  return { clicks, orders, conversion: conversionText(clicks, orders), signups };
}

export type MomMeasure = "clicks" | "signups" | "orders" | "conversion" | "sales" | "commission";
/** The tiles and admin columns in display order; a Health that does not send a measure simply shows fewer tiles. */
export const MOM_MEASURES: readonly { key: MomMeasure; label: string }[] = [
  { key: "clicks", label: "Clicks" },
  { key: "signups", label: "Sign ups" },
  { key: "orders", label: "Orders with code" },
  { key: "conversion", label: "Conversion" },
  { key: "sales", label: "Sales" },
  { key: "commission", label: "Commission earned" },
];
const MEASURE_KEYS: readonly string[] = MOM_MEASURES.map((m) => m.key);

export type MomChange =
  /** `points` (T41): the conversion's change in percentage points; the tiles show it instead of the relative percent. */
  | { kind: "change"; percent: number; previousText: string; points?: number }
  | { kind: "tracking-started"; text: string }
  | { kind: "none-last-month"; text: string }
  | { kind: "no-clicks"; text: string }
  | { kind: "no-rate"; text: string }
  | { kind: "unavailable"; text: string };

export interface MomReading {
  measure: MomMeasure;
  label: string;
  /** Month to date, preformatted by Health (count, "9.1%", money), null when unavailable. */
  value: string | null;
  sortValue: number | null;
  change: MomChange;
}

/** The tiles' slice of the relayed payload (`mom`). */
export interface MomSeries {
  caption: string;
  comparable: boolean;
  combined: MomReading[];
  health: MomReading[];
  daily: MomReading[] | null;
}

/**
 * Percentage change from `previous` to `current`, one decimal, or null when
 * there is nothing to compare against (previous 0 or not finite). Never divides by zero (same as Health).
 */
export function percentChange(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

/** "Up 12.5%" / "Down 3.0%" / "No change", or in points for the conversion: "Down 0.6 pts" (sentence case, no symbols the UI does not draw). */
export function changeText(value: number, unit: "percent" | "points" = "percent"): string {
  if (value === 0) return "No change";
  const abs = Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${value > 0 ? "Up" : "Down"} ${abs}${unit === "points" ? " pts" : "%"}`;
}

/** What a change tile shows: the conversion's points when Health sent them, otherwise the relative percent. */
export const changeValue = (change: Extract<MomChange, { kind: "change" }>): { value: number; unit: "percent" | "points" } =>
  change.points !== undefined ? { value: change.points, unit: "points" } : { value: change.percent, unit: "percent" };

/* Shape checks for the relayed payload: a field that does not have the expected shape reads as not available, never as zeros. */
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

export const isTrendPoint = (v: unknown): v is TrendPoint =>
  isRecord(v) && isDay(v.day) && isFiniteNumber(v.clicks) && isFiniteNumber(v.orders) && (v.conversion === null || isFiniteNumber(v.conversion)) && (v.signups === undefined || isFiniteNumber(v.signups));
const isTrendPoints = (v: unknown): v is TrendPoint[] => Array.isArray(v) && v.every(isTrendPoint);

/** The `trend` field: the series, null when Health said it is unavailable or the shape is wrong, undefined when the field is absent (older Health). */
export function asTrendSeries(v: unknown): TrendSeries | null | undefined {
  if (v === undefined) return undefined;
  if (!isRecord(v)) return null;
  if (!Array.isArray(v.days) || !v.days.every(isDay) || !isDay(v.trackingStarted) || typeof v.ordersAvailable !== "boolean") return null;
  if (v.signupsAvailable !== undefined && typeof v.signupsAvailable !== "boolean") return null;
  if (!isTrendPoints(v.health) || !isTrendPoints(v.combined) || !(v.daily === null || isTrendPoints(v.daily))) return null;
  return {
    days: v.days,
    trackingStarted: v.trackingStarted,
    ordersAvailable: v.ordersAvailable,
    ...(typeof v.signupsAvailable === "boolean" ? { signupsAvailable: v.signupsAvailable } : {}),
    health: v.health,
    daily: v.daily,
    combined: v.combined,
  };
}

export const isMomChange = (v: unknown): v is MomChange =>
  isRecord(v) &&
  (v.kind === "change"
    ? isFiniteNumber(v.percent) && typeof v.previousText === "string" && (v.points === undefined || isFiniteNumber(v.points))
    : ["tracking-started", "none-last-month", "no-clicks", "no-rate", "unavailable"].includes(String(v.kind)) && typeof v.text === "string");

export const isMomReading = (v: unknown): v is MomReading =>
  isRecord(v) &&
  MEASURE_KEYS.includes(String(v.measure)) &&
  typeof v.label === "string" &&
  (v.value === null || typeof v.value === "string") &&
  (v.sortValue === null || isFiniteNumber(v.sortValue)) &&
  isMomChange(v.change);

/** A row's five readings (admin payload `mom`), null when absent or malformed. */
export function asMomReadings(v: unknown): MomReading[] | null {
  return Array.isArray(v) && v.every(isMomReading) ? v : null;
}

/** The `mom` field: the tiles, null when unavailable or malformed, undefined when absent (older Health). */
export function asMomSeries(v: unknown): MomSeries | null | undefined {
  if (v === undefined) return undefined;
  if (!isRecord(v) || typeof v.caption !== "string" || typeof v.comparable !== "boolean") return null;
  const combined = asMomReadings(v.combined);
  const health = asMomReadings(v.health);
  const daily = v.daily === null ? null : asMomReadings(v.daily);
  if (!combined || !health || (v.daily !== null && !daily)) return null;
  return { caption: v.caption, comparable: v.comparable, combined, health, daily };
}
