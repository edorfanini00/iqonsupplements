// @vitest-environment jsdom
// Daily portal read-outs of the share-link counters kept by IQON Health: the dashboard card (both links,
// today / 7 / 30 days / all time, clicks and code orders) and the admin roster Clicks column. Synthetic data.
import { afterEach, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LinkClicksCard } from "../../components/affiliates/LinkClicksCard";
import AffiliatesPage from "../../app/affiliates/admin/affiliates/page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const counts = (today: number, d7: number, d30: number, all: number) => ({ today, d7, d30, all });
const payload = {
  timeZone: "America/New_York",
  today: "2026-12-16",
  health: { code: "GRACIE15", url: "https://www.iqonhealth.com/r/GRACIE15", clicks: counts(2, 9, 31, 120), orders: counts(0, 1, 4, 11) },
  daily: { code: "GRACIE10", url: "https://www.iqondaily.com/r/GRACIE10", clicks: counts(1, 5, 12, 1234), orders: null },
};
const cells = (testId: string, measure: string) =>
  Array.from(screen.getByTestId(testId).querySelectorAll(`[data-measure="${measure}"]`)).map((el) => [el.getAttribute("data-window"), el.textContent]);

it("dashboard card: one card per link named by what it sells, Copy, then clicks and orders per window", async () => {
  const fetcher = vi.fn(async () => Response.json(payload));
  vi.stubGlobal("fetch", fetcher);
  render(React.createElement(LinkClicksCard));
  await screen.findByTestId("link-clicks-health");
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][0]).toBe("/api/affiliates/link-clicks");
  expect(cells("link-clicks-health", "clicks")).toEqual([["today", "2"], ["d7", "9"], ["d30", "31"], ["all", "120"]]);
  expect(cells("link-clicks-health", "orders")).toEqual([["today", "0"], ["d7", "1"], ["d30", "4"], ["all", "11"]]);
  expect(cells("link-clicks-daily", "clicks")).toEqual([["today", "1"], ["d7", "5"], ["d30", "12"], ["all", "1,234"]]);
  // Unavailable orders are named once: never a fake 0, never a dash.
  expect(cells("link-clicks-daily", "orders")).toEqual([[null, "Orders are not available right now."]]);
  expect(screen.getByTestId("link-clicks-card").textContent).not.toMatch(/[\u2013\u2014]/);
  // Owner steer: "Peptides" (iqonhealth.com) and "Supplements & Skincare" (iqondaily.com), not brand names.
  const health = screen.getByTestId("link-clicks-health");
  const daily = screen.getByTestId("link-clicks-daily");
  expect(health.querySelector("h3")?.textContent).toBe("Peptides");
  expect(health.textContent).toContain("iqonhealth.com");
  expect(daily.querySelector("h3")?.textContent).toBe("Supplements & Skincare");
  expect(screen.getByTestId("link-clicks-card").textContent).not.toMatch(/IQON (Health|Daily)/);
  expect(screen.getByLabelText("Your Supplements & Skincare link").textContent).toBe("iqondaily.com/r/GRACIE10");
  // Tiles: 2 x 2 on a phone, 4 across from sm; each reads "<n> clicks / <n> orders".
  expect(health.querySelector('[data-window="d30"]')?.textContent).toBe("30 days31 clicks4 orders");
  expect(health.querySelector("dl")?.className).toContain("grid-cols-2 sm:grid-cols-4");
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  fireEvent.click(screen.getByRole("button", { name: "Copy Supplements & Skincare link" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://www.iqondaily.com/r/GRACIE10"));
  expect(await screen.findByText("Copied")).toBeTruthy();
});

it("dashboard card: no confirmed Daily code yet -> Health link only, with a pending note; failure -> unavailable, no zeros", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...payload, daily: null })));
  render(React.createElement(LinkClicksCard));
  await screen.findByTestId("link-clicks-health");
  expect(screen.queryByTestId("link-clicks-daily")).toBeNull();
  expect(screen.getByTestId("link-clicks-daily-pending")).toBeTruthy();
  cleanup();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
  render(React.createElement(LinkClicksCard));
  expect(await screen.findByText("Clicks are not available right now.")).toBeTruthy();
  expect(screen.getByTestId("link-clicks-card").querySelectorAll("[data-measure]")).toHaveLength(0);
});

it("admin roster: Clicks column shows all-time total split Peptides / Supplements & Skincare, n/a when unavailable", async () => {
  const row = (id: string, promoCode: string, linkClicks: unknown) => ({
    id, firstName: "Synthetic", lastName: id, email: `${id}@local.invalid`, phone: "", promoCode, status: "active",
    commissionRate: 0.2, recurringCommissionRate: 0.1, couponRate: 0.15, supplementsCommissionRate: null, skincareCommissionRate: null,
    referrerId: null, referralCommissionRate: null, bonusThreshold: null, bonusRate: null, createdAt: "2026-12-01T00:00:00Z", bankInfo: null,
    stats: { totalOrders: 0, totalRevenue: 0, totalCommission: 0, pendingCommission: 0, paidCommission: 0, referralOrders: 0 }, lastPayoutAt: null, linkClicks,
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url === "/api/affiliates/admin/affiliates"
      ? Response.json({ affiliates: [row("a1", "GRACIE15", { health: 1200, daily: 34, total: 1234 }), row("a2", "MAYA15", null), row("a3", "OLD15", undefined)] })
      : Response.json({}),
  ));
  render(React.createElement(AffiliatesPage));
  const clickCells = await screen.findAllByTestId("roster-link-clicks");
  expect(screen.getByRole("columnheader", { name: "Clicks" })).toBeTruthy();
  expect(clickCells.map((c) => c.textContent)).toEqual(["1,234Peptides 1,200Supplements & Skincare 34", "n/a", "n/a"]);
});
