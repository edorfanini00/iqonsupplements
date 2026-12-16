// @vitest-environment jsdom
// Daily portal read-outs of the share-link counters kept by IQON Health (owner steer 2 and 3, 2026-12-16): the dashboard
// card (one period switcher, summary row, one card per link with clicks, orders and conversion), the admin roster Clicks
// column (total only, linked to the Link clicks view) and the admin Link clicks view (all affiliates). Synthetic data.
import { afterEach, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { LinkClicksCard } from "../../components/affiliates/LinkClicksCard";
import AffiliatesPage from "../../app/affiliates/admin/affiliates/page";
// The admin page reads ?affiliate= through next/navigation so a client-side navigation highlights too.
const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(nav.search) }));
import AdminLinkClicksPage from "../../app/affiliates/admin/link-clicks/page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  nav.search = "";
});

const counts = (today: number, d7: number, d30: number, all: number) => ({ today, d7, d30, all });
const payload = {
  timeZone: "America/New_York",
  today: "2026-12-16",
  health: { code: "GRACIE15", url: "https://www.iqonhealth.com/r/GRACIE15", clicks: counts(2, 9, 31, 120), orders: counts(0, 1, 4, 11) },
  daily: { code: "GRACIE10", url: "https://www.iqondaily.com/r/GRACIE10", clicks: counts(1, 5, 12, 1234), orders: null },
};
const measure = (testId: string, name: string) => screen.getByTestId(testId).querySelector(`[data-measure="${name}"]`)?.textContent;
const pick = (label: string) => fireEvent.click(screen.getByRole("button", { name: label }));

it("dashboard card: one period switcher drives the summary and one card per link (label, domain, link field, Copy, clicks, orders, conversion)", async () => {
  const fetcher = vi.fn(async () => Response.json(payload));
  vi.stubGlobal("fetch", fetcher);
  render(React.createElement(LinkClicksCard));
  await screen.findByTestId("link-clicks-health");
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][0]).toBe("/api/affiliates/link-clicks");
  // Default 30 days. Summary = both links; daily orders unavailable -> summary orders not available, never a fake 0.
  expect(screen.getByRole("button", { name: "30 days" }).getAttribute("aria-pressed")).toBe("true");
  expect([...screen.getByRole("group", { name: "Period" }).querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Today", "7 days", "30 days", "All time"]);
  expect(measure("link-clicks-summary", "clicks")).toBe("43");
  expect(measure("link-clicks-summary", "orders")).toBe("Not available");
  expect(measure("link-clicks-health-stats", "clicks")).toBe("31");
  expect(measure("link-clicks-health-stats", "orders")).toBe("4");
  expect(measure("link-clicks-health-stats", "conversion")).toBe("Conversion 12.9%");
  expect(measure("link-clicks-daily-stats", "clicks")).toBe("12");
  expect(measure("link-clicks-daily-stats", "orders")).toBe("Not available");
  expect(measure("link-clicks-daily-stats", "conversion")).toBe("Conversion is not available right now.");
  pick("All time");
  expect(measure("link-clicks-summary", "clicks")).toBe("1,354");
  expect(measure("link-clicks-health-stats", "clicks")).toBe("120");
  expect(measure("link-clicks-health-stats", "orders")).toBe("11");
  expect(measure("link-clicks-daily-stats", "clicks")).toBe("1,234");
  pick("Today");
  expect(measure("link-clicks-health-stats", "clicks")).toBe("2");
  expect(measure("link-clicks-health-stats", "conversion")).toBe("Conversion 0.0%");
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("link-clicks-card").textContent).not.toMatch(/[–—]/);
  // Owner steer: "Peptides" (iqonhealth.com) and "Supplements & Skincare" (iqondaily.com), not brand names.
  const health = screen.getByTestId("link-clicks-health");
  const daily = screen.getByTestId("link-clicks-daily");
  expect(health.querySelector("h3")?.textContent).toBe("Peptides");
  expect(health.textContent).toContain("iqonhealth.com");
  expect(daily.querySelector("h3")?.textContent).toBe("Supplements & Skincare");
  expect(screen.getByTestId("link-clicks-card").textContent).not.toMatch(/IQON (Health|Daily)/);
  // Link field: the domain part truncates when narrow (320), the code never shrinks; the full URL is on the title and the clipboard.
  const field = screen.getByLabelText("Your Supplements & Skincare link");
  expect(field.textContent).toBe("iqondaily.com/r/GRACIE10");
  expect(field.getAttribute("title")).toBe("https://www.iqondaily.com/r/GRACIE10");
  const [prefix, code] = Array.from(field.children) as HTMLElement[];
  expect(prefix.textContent).toBe("iqondaily.com/r/");
  expect(prefix.className).toContain("truncate");
  expect(code.textContent).toBe("GRACIE10");
  expect(code.className).toContain("shrink-0");
  expect(screen.getByTestId("link-clicks-card").textContent).not.toMatch(/\b(YOUR LINKS|COPY LINK|TODAY|ALL TIME)\b/);
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  fireEvent.click(screen.getByRole("button", { name: "Copy Supplements & Skincare link" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://www.iqondaily.com/r/GRACIE10"));
  expect(await screen.findByText("Copied")).toBeTruthy();
});

it("dashboard card: no clicks in a period reads as such; no confirmed Daily code yet -> one link with a pending note; failure -> unavailable, no zeros", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...payload, daily: { ...payload.daily, clicks: counts(0, 0, 0, 10), orders: counts(0, 0, 0, 1) } })));
  render(React.createElement(LinkClicksCard));
  await screen.findByTestId("link-clicks-daily");
  expect(measure("link-clicks-daily-stats", "conversion")).toBe("No clicks in this period yet.");
  expect(measure("link-clicks-summary", "orders")).toBe("4");
  pick("All time");
  expect(measure("link-clicks-daily-stats", "conversion")).toBe("Conversion 10.0%");
  cleanup();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...payload, daily: null })));
  render(React.createElement(LinkClicksCard));
  await screen.findByTestId("link-clicks-health");
  expect(screen.queryByTestId("link-clicks-daily")).toBeNull();
  expect(screen.getByText("Your link")).toBeTruthy();
  expect(screen.getByTestId("link-clicks-daily-pending")).toBeTruthy();
  expect(measure("link-clicks-summary", "clicks")).toBe("31");
  cleanup();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
  render(React.createElement(LinkClicksCard));
  expect(await screen.findByText("Clicks are not available right now.")).toBeTruthy();
  expect(screen.getByTestId("link-clicks-card").querySelectorAll("[data-measure]")).toHaveLength(0);
});

const rosterRow = (id: string, promoCode: string, linkClicks: unknown) => ({
  id, firstName: "Synthetic", lastName: id, email: `${id}@local.invalid`, phone: "", promoCode, status: "active",
  commissionRate: 0.2, recurringCommissionRate: 0.1, couponRate: 0.15, supplementsCommissionRate: null, skincareCommissionRate: null,
  referrerId: null, referralCommissionRate: null, bonusThreshold: null, bonusRate: null, createdAt: "2026-12-01T00:00:00Z", bankInfo: null,
  stats: { totalOrders: 0, totalRevenue: 0, totalCommission: 0, pendingCommission: 0, paidCommission: 0, referralOrders: 0 }, lastPayoutAt: null, linkClicks,
});

it("admin roster: Clicks column shows the all-time total only, linked to that affiliate's row in Link clicks; n/a when unavailable", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url === "/api/affiliates/admin/affiliates"
      ? Response.json({ affiliates: [rosterRow("a1", "GRACIE15", { health: 1200, daily: 34, total: 1234 }), rosterRow("a2", "MAYA15", null), rosterRow("a3", "OLD15", undefined)] })
      : Response.json({}),
  ));
  render(React.createElement(AffiliatesPage));
  const clickCells = await screen.findAllByTestId("roster-link-clicks");
  expect(screen.getByRole("columnheader", { name: "Clicks" })).toBeTruthy();
  expect(clickCells.map((c) => c.textContent)).toEqual(["1,234", "n/a", "n/a"]);
  expect(clickCells[0].querySelector("a")?.getAttribute("href")).toBe("/affiliates/admin/link-clicks?affiliate=a1");
  expect(clickCells[0].textContent).not.toMatch(/Peptides|Supplements/);
});

const adminEntry = (id: string, name: string, code: string, dailyCode: string | null, health: [number, number, number, number], daily: [number, number, number, number], orders: [number, number, number, number]) => ({
  id, name, code, dailyCode, status: "active",
  health: { clicks: counts(...health), orders: counts(...orders) },
  daily: { clicks: counts(...daily), orders: counts(0, 0, 0, 0) },
});
const adminPayload = {
  ok: true, timeZone: "America/New_York", today: "2026-12-16", clicksAvailable: true, ordersAvailable: true,
  affiliates: [
    adminEntry("aff-1", "Gracie Test", "GRACIE15", "GRACIE10", [3, 40, 200, 1200], [0, 2, 9, 34], [1, 4, 18, 96]),
    adminEntry("aff-2", "Maya Rivera", "MAYA20", null, [10, 60, 150, 900], [5, 20, 100, 400], [0, 2, 30, 100]),
    adminEntry("aff-3", "Zed Zero", "ZED15", null, [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]),
  ],
};
const rowNames = () => [...screen.getByTestId("admin-link-clicks-rows").querySelectorAll("tr")].map((tr) => tr.querySelector("td")?.textContent);
const total = (name: string) => screen.getByTestId(`link-clicks-total-${name}`).querySelector("[data-measure]")?.textContent;

it("admin Link clicks view: totals, one row per affiliate (sorted, searchable, zero-click last), phone cards, CSV export for the period", async () => {
  nav.search = "affiliate=aff-1";
  Element.prototype.scrollIntoView = vi.fn();
  const fetcher = vi.fn(async () => Response.json(adminPayload));
  vi.stubGlobal("fetch", fetcher);
  render(React.createElement(AdminLinkClicksPage));
  await screen.findByTestId("admin-link-clicks-rows");
  expect(fetcher.mock.calls[0][0]).toBe("/api/affiliates/admin/link-clicks");
  expect(total("clicks")).toBe("459");
  expect(total("orders")).toBe("48");
  expect(total("conversion")).toBe("10.5%");
  expect(rowNames()).toEqual(["Maya Rivera", "Gracie Test", "Zed Zero"]);
  expect([...screen.getAllByRole("columnheader")].map((th) => th.textContent)).toEqual(["Affiliate", "Code", "Peptides clicks", "Supplements & Skincare clicks", "Total clicks", "Orders", "Conversion"]);
  expect(screen.getByRole("columnheader", { name: "Total clicks" }).getAttribute("aria-sort")).toBe("descending");
  expect(screen.getByTestId("admin-link-clicks-rows").querySelector("tr[data-highlight]")?.getAttribute("data-affiliate")).toBe("aff-1");
  const cards = screen.getByTestId("admin-link-clicks-cards").querySelectorAll("li");
  expect(cards).toHaveLength(3);
  expect(cards[0].textContent).toContain("Maya Rivera");
  expect(cards[0].textContent).toContain("Peptides150");
  expect(cards[0].textContent).toContain("Supplements & Skincare100");
  expect(cards[0].textContent).toContain("Total clicks250");
  expect(screen.getByTestId("link-clicks-export").getAttribute("href")).toBe("/api/affiliates/admin/link-clicks?format=csv&period=d30");
  fireEvent.click(within(screen.getByRole("columnheader", { name: "Peptides clicks" })).getByRole("button"));
  expect(rowNames()).toEqual(["Gracie Test", "Maya Rivera", "Zed Zero"]);
  fireEvent.click(screen.getByRole("button", { name: "All time" }));
  expect(total("clicks")).toBe("2,534");
  expect(screen.getByTestId("link-clicks-export").getAttribute("href")).toBe("/api/affiliates/admin/link-clicks?format=csv&period=all");
  fireEvent.change(screen.getByLabelText("Search affiliates"), { target: { value: "gracie10" } });
  expect(rowNames()).toEqual(["Gracie Test"]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toMatch(/[–—]/);
  cleanup();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 403 })));
  render(React.createElement(AdminLinkClicksPage));
  expect((await screen.findByRole("alert")).textContent).toContain("not available right now");
});

it("admin Link clicks view: the search param arriving after the first render (client-side navigation from the roster) highlights, scrolls and jumps to the row's page", async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  const big = {
    ...adminPayload,
    affiliates: Array.from({ length: 120 }, (_, i) => adminEntry(`a${i}`, `Affiliate ${String(i).padStart(3, "0")}`, `CODE${i}`, null, [0, 0, 120 - i, 120 - i], [0, 0, 0, 0], [0, 0, 1, 1])),
  };
  const fetcher = vi.fn(async () => Response.json(big));
  vi.stubGlobal("fetch", fetcher);
  const view = render(React.createElement(AdminLinkClicksPage));
  await screen.findByTestId("admin-link-clicks-rows");
  expect(screen.getByTestId("admin-link-clicks-rows").querySelector("tr[data-highlight]")).toBeNull();
  expect(scroll).not.toHaveBeenCalled();
  // Next commits the new URL after the page is already mounted: useSearchParams re-renders with the id.
  nav.search = "affiliate=a77";
  view.rerender(React.createElement(AdminLinkClicksPage));
  await waitFor(() => expect(screen.getByTestId("admin-link-clicks-rows").querySelector("tr[data-highlight]")?.getAttribute("data-affiliate")).toBe("a77"));
  expect(screen.getByTestId("admin-link-clicks-pages").textContent).toContain("Showing 51 to 100 of 120");
  await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
  // A second affiliate (back/forward) moves the highlight and scrolls again, once.
  nav.search = "affiliate=a3";
  view.rerender(React.createElement(AdminLinkClicksPage));
  await waitFor(() => expect(screen.getByTestId("admin-link-clicks-rows").querySelector("tr[data-highlight]")?.getAttribute("data-affiliate")).toBe("a3"));
  expect(screen.getByTestId("admin-link-clicks-pages").textContent).toContain("Showing 1 to 50 of 120");
  await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
  expect(fetcher).toHaveBeenCalledTimes(1);
});
