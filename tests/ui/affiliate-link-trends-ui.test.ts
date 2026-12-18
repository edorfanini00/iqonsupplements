// @vitest-environment jsdom
// T37 on the Daily portal: the click trend chart and the month over month tiles that IQON Health computes
// (lib/affiliate-link-trends.ts reads its preformatted payload), on the dashboard "Your links" card and the admin
// Link clicks view (combined chart and tiles, the "Month over month" table view, the open row's own trend).
// Honesty rules (owner, Dec 16): every link metric starts from zero at Dec 16, 2026 (lib/affiliate-link-clicks.ts; fixtures pin their own day), exact counts ("1 click"),
// "orders with code", a conversion from the first click with no cap (T56, as on IQON Health), "Tracking started" instead of fake changes.
import { afterEach, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { LinkClicksCard } from "../../components/affiliates/LinkClicksCard";
import { axisLabelIndices, ClickTrendChart, COUNT_STEPS, headlineDelta, monotonePath, niceMax, readoutText, summaryText } from "../../components/affiliates/shared/ClickTrendChart";
import { MomTiles } from "../../components/affiliates/shared/MomTiles";
import {
  asMomReadings,
  asMomSeries,
  asTrendSeries,
  changeText,
  changeValue,
  clicksText,
  conversionRate,
  conversionText,
  formatCount,
  LINK_TRACKING_START_DAY,
  ordersText,
  rangeSummary,
  trackingStartedText,
  type MomReading,
  type TrendPoint,
} from "../../lib/affiliate-link-trends";
const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(nav.search) }));
import AdminLinkClicksPage from "../../app/affiliates/admin/link-clicks/page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  nav.search = "";
});

const point = (day: string, clicks: number, orders: number): TrendPoint => ({ day, clicks, orders, conversion: conversionRate(clicks, orders) });
const days = ["2026-12-17", "2026-12-18", "2026-12-19"];
const trend = {
  days,
  trackingStarted: "2026-12-17",
  ordersAvailable: true,
  health: [point(days[0], 24, 1), point(days[1], 0, 0), point(days[2], 40, 2)],
  daily: [point(days[0], 6, 0), point(days[1], 0, 1), point(days[2], 10, 0)],
  combined: [point(days[0], 30, 1), point(days[1], 0, 1), point(days[2], 50, 2)],
};
const started = { kind: "tracking-started", text: "Tracking started Dec 17, 2026" } as const;
const reading = (measure: MomReading["measure"], label: string, value: string | null, sortValue: number | null, change: MomReading["change"]): MomReading => ({ measure, label, value, sortValue, change });
const startedReadings = (clicks: number, orders: number, sales: string, commission: string): MomReading[] => [
  reading("clicks", "Clicks", formatCount(clicks), clicks, started),
  reading("signups", "Sign ups", formatCount(Math.floor(clicks / 10)), Math.floor(clicks / 10), started),
  reading("orders", "Orders with code", formatCount(orders), orders, started),
  reading("conversion", "Conversion", conversionText(clicks, orders) ?? "No clicks yet", conversionRate(clicks, orders), started),
  reading("sales", "Sales", sales, Number(sales.replace(/[^0-9.]/g, "")), started),
  reading("commission", "Commission earned", commission, Number(commission.replace(/[^0-9.]/g, "")), started),
];
const comparableReadings: MomReading[] = [
  reading("clicks", "Clicks", "64", 64, { kind: "change", percent: 28, previousText: "50" }),
  reading("signups", "Sign ups", "9", 9, { kind: "change", percent: -10, previousText: "10" }),
  reading("orders", "Orders with code", "5", 5, { kind: "change", percent: 150, previousText: "2" }),
  reading("conversion", "Conversion", "7.8%", 0.078, { kind: "change", percent: 95, previousText: "4.0%", points: 3.8 }),
  reading("sales", "Sales", "$480.00", 480, { kind: "change", percent: -12.5, previousText: "$548.57" }),
  reading("commission", "Commission earned", "$48.00", 48, { kind: "none-last-month", text: "None in the same days last month" }),
];
const mom = {
  caption: "Dec 1 to 19 vs Nov 1 to 19",
  comparable: false,
  combined: startedReadings(80, 4, "$320.00", "$32.00"),
  health: startedReadings(64, 3, "$240.00", "$24.00"),
  daily: startedReadings(16, 1, "$80.00", "$8.00"),
};
const counts = (today: number, d7: number, d30: number, all: number) => ({ today, d7, d30, all });
const payload = {
  timeZone: "America/New_York",
  today: "2026-12-19",
  health: { code: "GRACIE15", url: "https://www.iqonhealth.com/r/GRACIE15", clicks: counts(40, 64, 64, 64), orders: counts(2, 3, 3, 3) },
  daily: { code: "GRACIE10", url: "https://www.iqondaily.com/r/GRACIE10", clicks: counts(10, 16, 16, 16), orders: counts(0, 1, 1, 1) },
  trend,
  mom,
};

it("pure helpers: exact counts with the right unit, a conversion from the first click with no cap, sentence-case changes, tracking start", () => {
  expect(LINK_TRACKING_START_DAY).toBe("2026-12-16");
  expect(trackingStartedText()).toBe("Tracking started Dec 16, 2026");
  expect([clicksText(0), clicksText(1), clicksText(2), clicksText(12345)]).toEqual(["0 clicks", "1 click", "2 clicks", "12,345 clicks"]);
  expect([ordersText(1), ordersText(3)]).toEqual(["1 order with code", "3 orders with code"]);
  // T56 (IQON Health rule): orders divided by unique clicks from the first click, no cap (codes typed at checkout count
  // as orders too, so 2 clicks and 64 orders is 3,200.0%); null only without clicks.
  expect([conversionRate(0, 0), conversionRate(0, 3)]).toEqual([null, null]);
  expect(conversionRate(1, 0)).toBe(0);
  expect(conversionRate(19, 1)).toBeCloseTo(5.263, 3);
  expect(conversionRate(20, 1)).toBe(5);
  expect(conversionRate(25, 25)).toBe(100);
  expect(conversionRate(25, 26)).toBe(104);
  expect(conversionRate(2, 64)).toBe(3200);
  expect(conversionText(22, 2)).toBe("9.1%");
  expect(conversionText(1, 0)).toBe("0.0%");
  expect(conversionText(20, 21)).toBe("105.0%");
  expect(conversionText(2, 64)).toBe("3,200.0%");
  expect(conversionText(0, 4)).toBeNull();
  expect(rangeSummary(trend.combined)).toEqual({ clicks: 80, orders: 4, conversion: "5.0%", signups: null });
  expect(rangeSummary([])).toEqual({ clicks: 0, orders: 0, conversion: null, signups: 0 });
  // Sign ups (T42) are summed only when every point carries them; one point without turns the total off.
  const withSignups = trend.combined.map((p, i) => ({ ...p, signups: i === 0 ? 1 : 2 }));
  expect(rangeSummary(withSignups).signups).toBe(1 + 2 * (trend.combined.length - 1));
  expect(rangeSummary([withSignups[0], trend.combined[1]]).signups).toBeNull();
  expect([changeText(12.5), changeText(-3), changeText(0)]).toEqual(["Up 12.5%", "Down 3.0%", "No change"]);
  expect(changeText(1)).not.toMatch(/[+–—]/);
  // The conversion changes in percentage points (T41): 2.7% to 2.1% reads "Down 0.6 pts", never "Down 22.2%".
  expect([changeText(-0.6, "points"), changeText(2, "points"), changeText(0, "points")]).toEqual(["Down 0.6 pts", "Up 2.0 pts", "No change"]);
  expect(changeValue({ kind: "change", percent: -22.2, previousText: "2.7%", points: -0.6 })).toEqual({ value: -0.6, unit: "points" });
  expect(changeValue({ kind: "change", percent: 28, previousText: "50" })).toEqual({ value: 28, unit: "percent" });
  expect(niceMax(0, 4)).toBe(4);
  expect(niceMax(37, 4)).toBe(50);
  expect(niceMax(23, 4)).toBe(25);
  expect(niceMax(23, 4, COUNT_STEPS)).toBe(50);
  expect(axisLabelIndices(3)).toEqual([0, 1, 2]);
  expect(axisLabelIndices(90)).toEqual([0, 44, 89]);
  expect(axisLabelIndices(1)).toEqual([0]);
  // The curve is monotone: a flat run stays flat and a dip gets a horizontal tangent (no overshoot past the data).
  expect(monotonePath([{ x: 0, y: 100 }, { x: 10, y: 100 }, { x: 20, y: 100 }])).toBe("M0.0,100.0 C3.3,100.0 6.7,100.0 10.0,100.0 C13.3,100.0 16.7,100.0 20.0,100.0");
  expect(monotonePath([{ x: 0, y: 100 }, { x: 10, y: 20 }, { x: 20, y: 100 }])).toBe("M0.0,100.0 C3.3,60.0 6.7,20.0 10.0,20.0 C13.3,20.0 16.7,60.0 20.0,100.0");
  // The headline's change line: percent of clicks or points of the rates shown, only against a full earlier range; nothing divides by zero.
  const quiet = days.map((d) => point(d, 0, 0));
  expect(headlineDelta("clicks", trend.combined, trend.health, "7 days")).toBe("Up 25.0% vs the 7 days before, 64 clicks");
  expect(headlineDelta("clicks", trend.combined, quiet, "7 days")).toBe("No clicks in the 7 days before");
  expect(headlineDelta("clicks", trend.combined, trend.health.slice(1), "7 days")).toBe("No earlier 7 days to compare yet");
  expect(headlineDelta("conversion", trend.combined, trend.health, "7 days")).toBe("Up 0.3 pts vs the 7 days before, 4.7%");
  expect(headlineDelta("conversion", trend.combined, quiet, "7 days")).toBe("No clicks in the 7 days before");
  expect(headlineDelta("conversion", trend.daily, trend.health, "7 days")).toBe("Up 1.6 pts vs the 7 days before, 4.7%");
  expect(headlineDelta("conversion", quiet, trend.health, "7 days")).toBeNull();
  // A rate past 100% carries a thousands separator: the points still compare the full numbers ("3,200.0%" is 3,200, not 3).
  expect(headlineDelta("conversion", [point(days[0], 2, 64)], [point(days[0], 4, 2)], "7 days")).toBe("Up 3,150.0 pts vs the 7 days before, 50.0%");
  expect(readoutText(point("2026-12-17", 1, 0), true)).toBe("Thu, Dec 17: 1 click, 0 orders with code, conversion 0.0%");
  expect(readoutText(point("2026-12-17", 0, 2), true)).toBe("Thu, Dec 17: 0 clicks, 2 orders with code, conversion: No clicks yet");
  expect(readoutText(point("2026-12-19", 50, 2), true)).toBe("Sat, Dec 19: 50 clicks, 2 orders with code, conversion 4.0%");
  expect(readoutText(point("2026-12-19", 50, 2), false)).toBe("Sat, Dec 19: 50 clicks");
  expect(summaryText(trend.combined, "30 days", true)).toBe("Last 30 days: 80 clicks, 4 orders with code, conversion 5.0%.");
  expect(summaryText(trend.health, "7 days", false)).toBe("Last 7 days: 64 clicks.");
  // With sign ups (T42) the count sits between clicks and orders, singular at one, and never changes the drawing.
  expect(readoutText({ ...point("2026-12-19", 50, 2), signups: 1 }, true)).toBe("Sat, Dec 19: 50 clicks, 1 sign up, 2 orders with code, conversion 4.0%");
  expect(readoutText({ ...point("2026-12-19", 50, 2), signups: 0 }, false)).toBe("Sat, Dec 19: 50 clicks, 0 sign ups");
  // Health could not read the sign up table (signupsAvailable false): the text leaves sign ups out, never a made-up 0.
  expect(readoutText({ ...point("2026-12-19", 50, 2), signups: 0 }, true, false)).toBe("Sat, Dec 19: 50 clicks, 2 orders with code, conversion 4.0%");
  expect(summaryText(withSignups, "30 days", true, false)).toBe("Last 30 days: 80 clicks, 4 orders with code, conversion 5.0%.");
  expect(summaryText(withSignups, "30 days", true)).toBe(`Last 30 days: 80 clicks, ${1 + 2 * (trend.combined.length - 1)} sign ups, 4 orders with code, conversion 5.0%.`);
});

it("payload shape checks: a well formed trend / mom passes, a malformed one reads as unavailable (null), an absent field stays undefined (older Health)", () => {
  expect(asTrendSeries(trend)).toEqual(trend);
  // The sign up flag (T42) is kept when Health sends it and must be a boolean; an older Health without it is still accepted.
  expect(asTrendSeries({ ...trend, signupsAvailable: false })).toEqual({ ...trend, signupsAvailable: false });
  expect(asTrendSeries({ ...trend, signupsAvailable: true })?.signupsAvailable).toBe(true);
  expect(asTrendSeries({ ...trend, signupsAvailable: "no" })).toBeNull();
  expect(asTrendSeries(undefined)).toBeUndefined();
  expect(asTrendSeries(null)).toBeNull();
  expect(asTrendSeries({ ...trend, health: [{ day: "nope", clicks: 1, orders: 0, conversion: null }] })).toBeNull();
  expect(asTrendSeries({ ...trend, combined: [{ day: "2026-12-17", clicks: "1", orders: 0, conversion: null }] })).toBeNull();
  expect(asTrendSeries({ ...trend, daily: null })).toEqual({ ...trend, daily: null });
  expect(asMomSeries(mom)).toEqual(mom);
  expect(asMomSeries(undefined)).toBeUndefined();
  expect(asMomSeries({ ...mom, combined: [{ measure: "clicks" }] })).toBeNull();
  expect(asMomSeries({ ...mom, daily: null })).toEqual({ ...mom, daily: null });
  expect(asMomReadings(comparableReadings)).toEqual(comparableReadings);
  expect(asMomReadings([{ ...comparableReadings[0], change: { kind: "change", percent: "28" } }])).toBeNull();
  expect(asMomReadings(undefined)).toBeNull();
});

it("chart: headline total and change, a smooth curve per run of days with a value, Clicks / Conversion tabs, a card on hover or tap, link and range switches, honest empty states", () => {
  const { container, rerender } = render(React.createElement(ClickTrendChart, { trend, hasDaily: true, testId: "t" }));
  const chart = screen.getByTestId("t");
  expect(chart.getAttribute("data-range")).toBe("30");
  expect(chart.getAttribute("data-link")).toBe("combined");
  expect(chart.getAttribute("data-metric")).toBe("clicks");
  // Headline first: the exact total, then the change line in words when no full earlier range exists.
  expect(screen.getByTestId("t-total").textContent).toBe("80");
  expect(chart.textContent).toContain("Clicks, last 30 days");
  expect(screen.getByTestId("t-delta").textContent).toBe("No earlier 30 days to compare yet");
  expect(screen.getByTestId("t-summary").textContent).toBe("Last 30 days: 80 clicks, 4 orders with code, conversion 5.0%.");
  expect(container.querySelector("svg title")?.textContent).toBe("Last 30 days: 80 clicks, 4 orders with code, conversion 5.0%.");
  const hits = [...container.querySelectorAll("rect[data-day]")];
  expect(hits.map((b) => b.getAttribute("data-day"))).toEqual(days);
  expect(hits.map((b) => b.getAttribute("data-clicks"))).toEqual(["30", "0", "50"]);
  // Clicks are known every day: one curve (area + 2px brand line), no lone dots, a gradient fill, three date labels.
  expect(container.querySelectorAll("[data-curve='clicks'] path")).toHaveLength(2);
  expect(container.querySelector("[data-curve] path[stroke='#20282c']")?.getAttribute("stroke-width")).toBe("2");
  expect(container.querySelectorAll("circle[data-lone]")).toHaveLength(0);
  expect(container.querySelector("linearGradient")).toBeTruthy();
  expect([...container.querySelectorAll("svg > text")].map((x) => x.textContent)).toEqual(["Dec 17", "Dec 18", "Dec 19"]);
  expect(container.querySelector("clipPath rect")?.getAttribute("class")).toContain("motion-reduce:transition-none");
  // No card until a day is pointed at or tapped; then date, clicks, orders and conversion for that day.
  expect(screen.queryByTestId("t-readout")).toBeNull();
  fireEvent.pointerDown(hits[2]);
  expect(screen.getByTestId("t-readout").textContent).toContain("Sat, Dec 19: 50 clicks, 2 orders with code, conversion 4.0%");
  expect(container.querySelector("[data-crosshair]")).toBeTruthy();
  fireEvent.keyDown(container.querySelector("svg")!, { key: "ArrowLeft" });
  expect(screen.getByTestId("t-readout").textContent).toContain("Fri, Dec 18: 0 clicks, 1 order with code, conversion: No clicks yet");
  fireEvent.keyDown(container.querySelector("svg")!, { key: "Escape" });
  expect(screen.queryByTestId("t-readout")).toBeNull();
  expect(screen.getByTestId("t-since").textContent).toBe("Tracking started Dec 17, 2026, so the last 30 days show 3 days.");
  // Conversion tab: the rate curve breaks on Dec 18 (no clicks, so no rate): two lone dots, no path; the headline is the range rate.
  expect([...screen.getByRole("group", { name: "Measure" }).querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Clicks", "Conversion"]);
  expect(chart.textContent).not.toContain("Conversion is orders divided by unique clicks.");
  fireEvent.click(screen.getByRole("button", { name: "Conversion" }));
  expect(chart.getAttribute("data-metric")).toBe("conversion");
  expect(screen.getByTestId("t-total").textContent).toBe("5.0%");
  expect(container.querySelectorAll("[data-curve='conversion'] path")).toHaveLength(0);
  expect(container.querySelectorAll("circle[data-lone]")).toHaveLength(2);
  expect(chart.textContent).toContain("Conversion is orders divided by unique clicks. Orders with code include codes typed at checkout, so it can pass 100%.");
  expect(chart.textContent).not.toMatch(/20 clicks|Not enough clicks/);
  fireEvent.click(screen.getByRole("button", { name: "Clicks" }));
  expect([...screen.getByRole("group", { name: "Link" }).querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Both links", "Peptides", "Supplements & Skincare"]);
  expect([...screen.getByRole("group", { name: "Range" }).querySelectorAll("button")].map((b) => b.textContent)).toEqual(["7 days", "30 days", "90 days"]);
  // One row at 390 px (owner, Dec 16): the pill never wraps a label onto a second line; it scrolls sideways instead.
  const pill = screen.getByRole("group", { name: "Link" });
  expect(pill.className).toContain("flex-nowrap");
  expect(pill.className).toContain("overflow-x-auto");
  expect(pill.className).not.toContain("flex-wrap");
  for (const b of pill.querySelectorAll("button")) expect(b.className).toMatch(/shrink-0 .*whitespace-nowrap/);
  // The focus ring is drawn inside each button, so the scrolling pill cannot clip it (T41).
  for (const b of pill.querySelectorAll("button")) expect(b.className).toMatch(/focus-visible:outline-2 focus-visible:-outline-offset-2/);
  expect(pill.querySelector("button[aria-pressed='true']")?.className).toContain("focus-visible:outline-white");
  expect(pill.querySelector("button[aria-pressed='false']")?.className).toContain("focus-visible:outline-[#20282c]");
  fireEvent.click(screen.getByRole("button", { name: "Supplements & Skincare" }));
  expect(chart.getAttribute("data-link")).toBe("daily");
  expect(screen.getByTestId("t-total").textContent).toBe("16");
  expect(screen.getByTestId("t-summary").textContent).toBe("Last 30 days: 16 clicks, 1 order with code, conversion 6.3%.");
  // From the first click (T56): 16 clicks is a rate, days with clicks and no orders draw at 0.0%, the day without clicks breaks the line.
  fireEvent.click(screen.getByRole("button", { name: "Conversion" }));
  expect(screen.getByTestId("t-total").textContent).toBe("6.3%");
  expect(screen.getByTestId("t-total").getAttribute("data-sentence")).toBeNull();
  expect(screen.queryByTestId("t-empty")).toBeNull();
  expect(container.querySelectorAll("circle[data-lone]")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Clicks" }));
  fireEvent.pointerEnter([...container.querySelectorAll("rect[data-day]")][2]);
  expect(screen.getByTestId("t-readout").textContent).toContain("Sat, Dec 19: 10 clicks, 0 orders with code, conversion 0.0%");
  fireEvent.click(screen.getByRole("button", { name: "7 days" }));
  expect(chart.getAttribute("data-range")).toBe("7");
  expect(screen.queryByTestId("t-readout")).toBeNull();
  expect(screen.getByTestId("t-since").textContent).toBe("Tracking started Dec 17, 2026, so the last 7 days show 3 days.");
  expect(chart.textContent).not.toMatch(/[–—]/);
  // Ledger down: the clicks curve stays, the tabs and the rate go, and the summary says only clicks.
  rerender(React.createElement(ClickTrendChart, { trend: { ...trend, ordersAvailable: false }, hasDaily: true, testId: "t" }));
  expect(screen.getByTestId("t-summary").textContent).toBe("Last 7 days: 16 clicks.");
  expect(screen.queryByRole("group", { name: "Measure" })).toBeNull();
  expect(chart.textContent).toContain("Orders are not available right now, so conversion is not drawn.");
  fireEvent.pointerEnter([...container.querySelectorAll("rect[data-day]")][2]);
  expect(screen.getByTestId("t-readout").textContent).toContain("Sat, Dec 19: 10 clicks");
  expect(screen.getByTestId("t-readout").textContent).not.toContain("order");
  // One link only: no link selector, the Peptides series.
  rerender(React.createElement(ClickTrendChart, { trend: { ...trend, daily: null }, hasDaily: false, testId: "t" }));
  expect(screen.queryByRole("group", { name: "Link" })).toBeNull();
  expect(chart.getAttribute("data-link")).toBe("health");
  expect(screen.getByTestId("t-summary").textContent).toBe("Last 7 days: 64 clicks, 3 orders with code, conversion 4.7%.");
  // Nothing yet: an intentional empty chart (flat baseline, "First clicks will show here"), an honest 0, no change line; loading; unavailable.
  rerender(React.createElement(ClickTrendChart, { trend: { ...trend, days: [], health: [], daily: [], combined: [] }, hasDaily: true, testId: "t" }));
  expect(screen.getByTestId("t-since").textContent).toBe("Tracking started Dec 17, 2026. The first day shows here tomorrow.");
  expect(screen.getByTestId("t-empty").textContent).toBe("First clicks will show here");
  expect(container.querySelector("[data-baseline='flat']")).toBeTruthy();
  expect(screen.getByTestId("t-total").textContent).toBe("0");
  expect(screen.queryByTestId("t-delta")).toBeNull();
  const quiet = days.map((d) => point(d, 0, 0));
  rerender(React.createElement(ClickTrendChart, { trend: { ...trend, health: quiet, daily: quiet, combined: quiet }, hasDaily: true, testId: "t" }));
  expect(screen.getByTestId("t-empty").textContent).toBe("First clicks will show here");
  // No clicks in the range: the Conversion headline is a sentence and the plot says why it is empty.
  fireEvent.click(screen.getByRole("button", { name: "Conversion" }));
  expect(screen.getByTestId("t-total").textContent).toBe("No clicks yet");
  expect(screen.getByTestId("t-total").getAttribute("data-sentence")).toBe("true");
  expect(screen.getByTestId("t-empty").textContent).toBe("No clicks in this range yet");
  fireEvent.click(screen.getByRole("button", { name: "Clicks" }));
  rerender(React.createElement(ClickTrendChart, { trend: undefined, hasDaily: true, testId: "t" }));
  expect(screen.getByRole("status").textContent).toBe("Loading the trend…");
  rerender(React.createElement(ClickTrendChart, { trend: null, hasDaily: true, testId: "t" }));
  expect(chart.querySelector("[data-unavailable]")?.textContent).toBe("The trend is not available right now.");
});

it("tiles: six measures (sign ups, T42, second) with the preformatted value, 'Tracking started' on every tile before a full prior period, arrows and neutral words once comparable", () => {
  const { rerender } = render(React.createElement(MomTiles, { mom, link: "combined", testId: "m" }));
  const tiles = screen.getByTestId("m");
  expect([...tiles.querySelectorAll("[data-measure]")].map((t) => t.getAttribute("data-measure"))).toEqual(["clicks", "signups", "orders", "conversion", "sales", "commission"]);
  expect(screen.getByTestId("m-clicks").textContent).toBe("Clicks80Tracking started Dec 17, 2026");
  expect(screen.getByTestId("m-signups").textContent).toBe("Sign ups8Tracking started Dec 17, 2026");
  expect(screen.getByTestId("m-orders").textContent).toBe("Orders with code4Tracking started Dec 17, 2026");
  expect(screen.getByTestId("m-conversion").textContent).toBe("Conversion5.0%Tracking started Dec 17, 2026");
  expect(screen.getByTestId("m-sales").textContent).toBe("Sales$320.00Tracking started Dec 17, 2026");
  expect(screen.getByTestId("m-commission").textContent).toBe("Commission earned$32.00Tracking started Dec 17, 2026");
  expect(tiles.querySelectorAll("[data-change='change']")).toHaveLength(0);
  rerender(React.createElement(MomTiles, { mom, link: "daily", testId: "m" }));
  expect(screen.getByTestId("m-conversion").textContent).toBe("Conversion6.3%Tracking started Dec 17, 2026");
  rerender(React.createElement(MomTiles, { mom: { ...mom, comparable: true, combined: comparableReadings }, link: "combined", testId: "m" }));
  expect(screen.getByTestId("m-clicks").textContent).toBe("Clicks64Up 28.0%from 50");
  expect(screen.getByTestId("m-sales").textContent).toBe("Sales$480.00Down 12.5%from $548.57");
  // Conversion in points (T41): the tile shows Health's `points`, not the relative percent.
  expect(screen.getByTestId("m-conversion").textContent).toBe("Conversion7.8%Up 3.8 ptsfrom 4.0%");
  expect(screen.getByTestId("m-conversion").querySelector("[data-change]")?.getAttribute("data-points")).toBe("3.8");
  expect(screen.getByTestId("m-commission").textContent).toBe("Commission earned$48.00None in the same days last month");
  // One footnote line under the tiles (T41): a refund counts on its original order's day.
  expect(screen.getByTestId("m-note").textContent).toBe("Refunds can lower past months.");
  expect(screen.getByTestId("m-clicks").querySelector("svg.lucide-arrow-up")).toBeTruthy();
  expect(screen.getByTestId("m-sales").querySelector("svg.lucide-arrow-down")).toBeTruthy();
  // Neutral colors only: no green or red classes anywhere in the tiles.
  expect(tiles.innerHTML).not.toMatch(/green|red|emerald|rose/);
  expect(tiles.textContent).not.toMatch(/[–—+]/);
  rerender(React.createElement(MomTiles, { mom: undefined, link: "combined", testId: "m" }));
  expect(screen.getByRole("status").textContent).toBe("Loading month over month…");
  rerender(React.createElement(MomTiles, { mom: null, link: "combined", testId: "m" }));
  expect(screen.getByText("Month over month is not available right now.")).toBeTruthy();
});

it("dashboard card: the relayed payload's trend and mom render below the link cards with one link selector for the tiles; an older payload shows neither block", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(payload)));
  render(React.createElement(LinkClicksCard));
  await screen.findByTestId("link-clicks-health");
  expect(screen.getByTestId("link-clicks-trend").querySelector("h3")?.textContent).toBe("Daily clicks");
  expect(screen.getByTestId("click-trend-summary").textContent).toBe("Last 30 days: 80 clicks, 4 orders with code, conversion 5.0%.");
  expect(screen.getByTestId("link-clicks-mom-caption").textContent).toBe("Dec 1 to 19 vs Nov 1 to 19, New York time.");
  expect(screen.getByTestId("link-clicks-mom-tiles-clicks").textContent).toBe("Clicks80Tracking started Dec 17, 2026");
  fireEvent.click(within(screen.getByRole("group", { name: "Month over month link" })).getByRole("button", { name: "Peptides" }));
  expect(screen.getByTestId("link-clicks-mom-tiles").getAttribute("data-link")).toBe("health");
  expect(screen.getByTestId("link-clicks-mom-tiles-clicks").textContent).toBe("Clicks64Tracking started Dec 17, 2026");
  // The chart keeps its own link choice.
  expect(screen.getByTestId("click-trend").getAttribute("data-link")).toBe("combined");
  expect(screen.getByTestId("link-clicks-card").textContent).not.toMatch(/[–—]/);
  cleanup();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...payload, trend: null, mom: null })));
  render(React.createElement(LinkClicksCard));
  await screen.findByTestId("link-clicks-health");
  expect(screen.getByTestId("link-clicks-trend").querySelector("[data-unavailable]")?.textContent).toBe("The trend is not available right now.");
  expect(screen.getByTestId("link-clicks-mom").textContent).toContain("Month over month is not available right now.");
  cleanup();
  const older = Object.fromEntries(Object.entries(payload).filter(([k]) => k !== "trend" && k !== "mom"));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(older)));
  render(React.createElement(LinkClicksCard));
  await screen.findByTestId("link-clicks-health");
  expect(screen.queryByTestId("link-clicks-trend")).toBeNull();
  expect(screen.queryByTestId("link-clicks-mom")).toBeNull();
});

const adminEntry = (id: string, name: string, code: string, dailyCode: string | null, health: [number, number, number, number], daily: [number, number, number, number], orders: [number, number, number, number], momRows: MomReading[] | null) => ({
  id, name, code, dailyCode, status: "active",
  health: { clicks: counts(...health), orders: counts(...orders) },
  daily: { clicks: counts(...daily), orders: counts(0, 0, 0, 0) },
  mom: momRows,
});
const adminPayload = {
  ok: true, timeZone: "America/New_York", today: "2026-12-19", clicksAvailable: true, ordersAvailable: true,
  affiliates: [
    adminEntry("aff-1", "Gracie Test", "GRACIE15", "GRACIE10", [40, 64, 64, 64], [10, 16, 16, 16], [2, 3, 3, 3], comparableReadings),
    adminEntry("aff-2", "Maya Rivera", "MAYA20", null, [10, 60, 150, 900], [5, 20, 100, 400], [0, 2, 30, 100], [
      reading("clicks", "Clicks", "150", 150, { kind: "change", percent: 50, previousText: "100" }),
      reading("orders", "Orders with code", "30", 30, { kind: "change", percent: -25, previousText: "40" }),
      reading("conversion", "Conversion", "20.0%", 0.2, { kind: "change", percent: -50, previousText: "40.0%" }),
      reading("sales", "Sales", "$3,000.00", 3000, { kind: "change", percent: 20, previousText: "$2,500.00" }),
      reading("commission", "Commission earned", "$300.00", 300, { kind: "change", percent: 20, previousText: "$250.00" }),
    ]),
    adminEntry("aff-3", "Zed Zero", "ZED15", null, [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], startedReadings(0, 0, "$0.00", "$0.00")),
  ],
  trend: { ...trend, combined: trend.combined.map((p) => ({ ...p, clicks: p.clicks * 2 })) },
  mom,
};
const rowNames = () => [...screen.getByTestId("admin-link-clicks-rows").querySelectorAll("tr:not([data-panel])")].map((tr) => tr.querySelector("td button")?.textContent);

it("admin view: combined chart and tiles in the totals, the 'Month over month' table view sorts by change with 'Orders with code' columns, opening a row fetches that affiliate's trend through the relayed path", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const fetcher = vi.fn(async (url: string) =>
    url === "/api/affiliates/admin/link-clicks"
      ? Response.json(adminPayload)
      : url === "/api/affiliates/admin/link-clicks?view=trend&affiliate=aff-1"
        ? Response.json({ ok: true, affiliate: { id: "aff-1", name: "Gracie Test" }, trend, mom: { ...mom, comparable: true, combined: comparableReadings } })
        : new Response("{}", { status: 404 }),
  );
  vi.stubGlobal("fetch", fetcher);
  render(React.createElement(AdminLinkClicksPage));
  await screen.findByTestId("admin-link-clicks-rows");
  // Totals: every affiliate's chart and tiles, one link selector shared by both.
  expect(screen.getByTestId("admin-click-trend-summary").textContent).toBe("Last 30 days: 160 clicks, 4 orders with code, conversion 2.5%.");
  expect(screen.getByTestId("admin-link-clicks-mom-caption").textContent).toBe("Dec 1 to 19 vs Nov 1 to 19, New York time.");
  expect(screen.getByTestId("admin-mom-tiles-orders").textContent).toBe("Orders with code4Tracking started Dec 17, 2026");
  fireEvent.click(within(screen.getByTestId("admin-link-clicks-mom")).getByRole("button", { name: "Peptides" }));
  expect(screen.getByTestId("admin-click-trend").getAttribute("data-link")).toBe("health");
  expect(screen.getByTestId("admin-mom-tiles").getAttribute("data-link")).toBe("health");
  // By period view is unchanged.
  expect([...screen.getAllByRole("columnheader")].map((th) => th.textContent)).toEqual(["Affiliate", "Code", "Peptides clicks", "Supplements & Skincare clicks", "Total clicks", "Orders", "Conversion", "Sign ups", "Sign up rate"]);
  expect(rowNames()).toEqual(["Maya Rivera", "Gracie Test", "Zed Zero"]);
  // Month over month view: six sortable columns (sign ups second, T42), default clicks change descending, nothing-to-compare rows last.
  fireEvent.click(screen.getByRole("button", { name: "Month over month" }));
  expect([...screen.getAllByRole("columnheader")].map((th) => th.textContent)).toEqual(["Affiliate", "Code", "Clicks", "Sign ups", "Orders with code", "Conversion", "Sales", "Commission earned"]);
  expect(screen.getByRole("columnheader", { name: "Clicks" }).getAttribute("aria-sort")).toBe("descending");
  expect(rowNames()).toEqual(["Maya Rivera", "Gracie Test", "Zed Zero"]);
  const gracie = screen.getByTestId("admin-link-clicks-rows").querySelector("tr[data-affiliate='aff-1']") as HTMLElement;
  expect(gracie.querySelector("[data-measure='mom:orders']")?.textContent).toBe("5Up 150.0%from 2");
  expect(gracie.querySelector("[data-measure='mom:commission']")?.textContent).toBe("$48.00None in the same days last month");
  const zed = screen.getByTestId("admin-link-clicks-rows").querySelector("tr[data-affiliate='aff-3']")!;
  expect(zed.querySelector("[data-measure='mom:clicks']")?.textContent).toBe("0Tracking started Dec 17, 2026");
  // "No clicks yet" is set in the sentence style, never as a mono numeral (T41); numerals keep the mono style.
  const zedConversion = zed.querySelector("[data-measure='mom:conversion'] [data-sentence='true']")!;
  expect(zedConversion.textContent).toBe("No clicks yet");
  expect(zedConversion.className).toMatch(/text-xs font-medium/);
  expect(zedConversion.className).not.toContain("font-mono");
  expect(gracie.querySelector("[data-measure='mom:conversion'] p")?.className).toContain("font-mono");
  const zedCard = screen.getByTestId("admin-link-clicks-cards").querySelector("li[data-affiliate='aff-3'] [data-measure='mom:conversion'] [data-sentence='true']");
  expect(zedCard?.textContent).toBe("No clicks yet");
  fireEvent.click(within(screen.getByRole("columnheader", { name: "Orders with code" })).getByRole("button"));
  expect(rowNames()).toEqual(["Gracie Test", "Maya Rivera", "Zed Zero"]);
  fireEvent.click(within(screen.getByRole("columnheader", { name: "Orders with code" })).getByRole("button"));
  expect(screen.getByRole("columnheader", { name: "Orders with code" }).getAttribute("aria-sort")).toBe("ascending");
  expect(rowNames()).toEqual(["Maya Rivera", "Gracie Test", "Zed Zero"]);
  // Phone cards show the five measures too.
  const cards = screen.getByTestId("admin-link-clicks-cards").querySelectorAll("li");
  expect(cards[0].querySelector("[data-testid='admin-link-clicks-card-mom']")?.textContent).toContain("Orders with code30Down 25.0%from 40");
  // Open a row: one fetch on the same relayed path with ?view=trend&affiliate=, the panel shows that affiliate's chart and tiles.
  // (The phone card and the table row each render the panel; only one is laid out. Assert on the table's.)
  const table = within(screen.getByTestId("admin-link-clicks-table"));
  fireEvent.click(within(gracie).getByRole("button", { name: "Show Gracie Test trend" }));
  const panel = await table.findByTestId("admin-link-clicks-panel-aff-1");
  await waitFor(() => expect(table.getByTestId("admin-link-clicks-panel-aff-1-trend-summary").textContent).toBe("Last 30 days: 80 clicks, 4 orders with code, conversion 5.0%."));
  expect(fetcher.mock.calls.map((c) => c[0])).toEqual(["/api/affiliates/admin/link-clicks", "/api/affiliates/admin/link-clicks?view=trend&affiliate=aff-1"]);
  expect(panel.textContent).toContain("Gracie Test: month over month");
  expect(table.getByTestId("admin-link-clicks-panel-aff-1-mom-clicks").textContent).toBe("Clicks64Up 28.0%from 50");
  expect(screen.getByTestId("admin-link-clicks-cards").querySelector("[data-testid='admin-link-clicks-panel-aff-1']")).toBeTruthy();
  // Hide and show again: no second fetch.
  fireEvent.click(within(gracie).getByRole("button", { name: "Hide Gracie Test trend" }));
  expect(screen.queryByTestId("admin-link-clicks-panel-aff-1")).toBeNull();
  fireEvent.click(within(gracie).getByRole("button", { name: "Show Gracie Test trend" }));
  expect(table.getByTestId("admin-link-clicks-panel-aff-1-trend-summary")).toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(2);
  // A row whose trend cannot be read says so, never zeros.
  fireEvent.click(within(screen.getByTestId("admin-link-clicks-rows").querySelector("tr[data-affiliate='aff-2']") as HTMLElement).getByRole("button", { name: "Show Maya Rivera trend" }));
  expect((await table.findByRole("alert")).textContent).toBe("Maya Rivera's trend is not available right now.");
  expect(document.body.textContent).not.toMatch(/[–—]/);
  expect(document.body.innerHTML).not.toMatch(/text-(green|red|emerald|rose)/);
});

it("admin view: an older Health payload (no trend, mom or row readings) shows the table as before and 'Not available' in the month over month view", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const older = { ...adminPayload, affiliates: adminPayload.affiliates.map((a) => Object.fromEntries(Object.entries(a).filter(([k]) => k !== "mom"))) } as Record<string, unknown>;
  delete older.trend;
  delete older.mom;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(older)));
  render(React.createElement(AdminLinkClicksPage));
  await screen.findByTestId("admin-link-clicks-rows");
  expect(screen.queryByTestId("admin-link-clicks-trend")).toBeNull();
  expect(screen.queryByTestId("admin-link-clicks-mom")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Month over month" }));
  expect(rowNames()).toEqual(["Gracie Test", "Maya Rivera", "Zed Zero"]);
  expect(screen.getByTestId("admin-link-clicks-rows").querySelector("[data-measure='mom:clicks']")?.textContent).toBe("Not available");
});
