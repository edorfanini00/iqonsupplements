// @vitest-environment jsdom
// Daily portal read-outs of the share-link counters kept by IQON Health (owner steer 2 and 3, 2026-12-16): the dashboard
// card (one period switcher, summary row, one card per link with clicks, sign ups (T42), orders, conversion and sign up
// rate), the admin roster Clicks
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
  health: { code: "GRACIE15", url: "https://www.iqonhealth.com/r/GRACIE15", clicks: counts(2, 9, 31, 120), orders: counts(0, 1, 4, 11), signups: counts(1, 3, 6, 30) },
  daily: { code: "GRACIE10", url: "https://www.iqondaily.com/r/GRACIE10", clicks: counts(1, 5, 12, 1234), orders: null, signups: counts(0, 1, 2, 15) },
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
  // Sign ups (T42): the same helper as the conversion (T56: from the first click), so 6 on 31 and 2 on 12 are both rates.
  expect(measure("link-clicks-summary", "signups")).toBe("8");
  expect(measure("link-clicks-health-stats", "signups")).toBe("6");
  expect(measure("link-clicks-health-stats", "signup-rate")).toBe("Sign up rate 19.4%");
  expect(measure("link-clicks-daily-stats", "signups")).toBe("2");
  expect(measure("link-clicks-daily-stats", "signup-rate")).toBe("Sign up rate 16.7%");
  expect(measure("link-clicks-daily-stats", "clicks")).toBe("12");
  expect(measure("link-clicks-daily-stats", "orders")).toBe("Not available");
  expect(measure("link-clicks-daily-stats", "conversion")).toBe("Conversion is not available right now.");
  pick("All time");
  expect(measure("link-clicks-summary", "clicks")).toBe("1,354");
  expect(measure("link-clicks-summary", "signups")).toBe("45");
  expect(measure("link-clicks-daily-stats", "signup-rate")).toBe("Sign up rate 1.2%");
  expect(measure("link-clicks-health-stats", "clicks")).toBe("120");
  expect(measure("link-clicks-health-stats", "orders")).toBe("11");
  expect(measure("link-clicks-daily-stats", "clicks")).toBe("1,234");
  pick("Today");
  expect(measure("link-clicks-health-stats", "clicks")).toBe("2");
  // From the first click (IQON Health rule, T56): 2 clicks and no orders is a real 0.0%, 1 sign up on 2 clicks is 50.0%.
  expect(measure("link-clicks-health-stats", "conversion")).toBe("Conversion 0.0%");
  expect(measure("link-clicks-health-stats", "signup-rate")).toBe("Sign up rate 50.0%");
  // One sign up reads "Sign up 1" (no "1 sign ups"), and the summary adds the links.
  expect(measure("link-clicks-health-stats", "signups")).toBe("1");
  expect(screen.getByTestId("link-clicks-health-stats").querySelector('[data-measure="signups"]')?.parentElement?.querySelector("p")?.textContent).toBe("Sign up");
  expect(measure("link-clicks-summary", "signups")).toBe("1");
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

it("dashboard card: 0 clicks reads 'No clicks yet' (T56); no confirmed Daily code yet -> one link with a pending note; failure -> unavailable, no zeros", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...payload, daily: { ...payload.daily, clicks: counts(0, 0, 0, 20), orders: counts(0, 0, 0, 2) } })));
  render(React.createElement(LinkClicksCard));
  await screen.findByTestId("link-clicks-daily");
  expect(measure("link-clicks-daily-stats", "conversion")).toBe("Conversion: No clicks yet");
  expect(measure("link-clicks-daily-stats", "signup-rate")).toBe("Sign up rate: No clicks yet");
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

it("dashboard card (T39, T56): exact counts since the tracking start; 1 click reads 'Click 1'; conversion from the first click with no cap (2 clicks and 64 orders is 3,200.0%)", async () => {
  // today: the one click case; d7: 2 clicks, 64 code orders (codes typed at checkout count too); d30: more orders than clicks; all: a rate under 100%.
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...payload, health: { ...payload.health, clicks: counts(1, 2, 20, 1200), orders: counts(1, 64, 21, 96) }, daily: { ...payload.daily, clicks: counts(0, 0, 0, 0), orders: counts(0, 0, 0, 0) } })));
  render(React.createElement(LinkClicksCard));
  await screen.findByTestId("link-clicks-health");
  const labelOf = (id: string, name: string) => screen.getByTestId(id).querySelector(`[data-measure="${name}"]`)?.parentElement?.querySelector("p")?.textContent;
  pick("Today");
  expect(measure("link-clicks-summary", "clicks")).toBe("1");
  expect(labelOf("link-clicks-summary", "clicks")).toBe("Unique click");
  expect(measure("link-clicks-summary", "orders")).toBe("1");
  expect(labelOf("link-clicks-summary", "orders")).toBe("Order with your code");
  expect(measure("link-clicks-health-stats", "clicks")).toBe("1");
  expect(labelOf("link-clicks-health-stats", "clicks")).toBe("Unique click");
  expect(labelOf("link-clicks-daily-stats", "clicks")).toBe("Unique clicks");
  expect(measure("link-clicks-health-stats", "conversion")).toBe("Conversion 100.0%");
  pick("7 days");
  expect(measure("link-clicks-health-stats", "clicks")).toBe("2");
  expect(measure("link-clicks-health-stats", "orders")).toBe("64");
  expect(labelOf("link-clicks-health-stats", "orders")).toBe("Orders with your code");
  expect(measure("link-clicks-health-stats", "conversion")).toBe("Conversion 3,200.0%");
  pick("30 days");
  expect(measure("link-clicks-health-stats", "conversion")).toBe("Conversion 105.0%");
  pick("All time");
  expect(measure("link-clicks-health-stats", "clicks")).toBe("1,200");
  expect(measure("link-clicks-health-stats", "conversion")).toBe("Conversion 8.0%");
  const note = screen.getByTestId("link-clicks-note").textContent ?? "";
  expect(note).toContain("Since Dec 16, 2026, when link tracking started: all time means since then.");
  expect(note).toContain("Orders are orders placed with that link's code since then.");
  expect(note).toContain("Sign ups are new accounts created after arriving through that link, counted once each.");
  expect(note).toContain("Conversion is orders divided by unique clicks.");
  expect(note).toContain("A person counts once per hour per link");
  expect(note).not.toMatch(/20 clicks|Not enough clicks/);
  expect(screen.getByTestId("link-clicks-card").textContent).not.toMatch(/[–—]/);
});

it("dashboard card (T42): sign ups an older Health never sent or could not read say 'Not available', never 0; the rate has no cap (T56)", async () => {
  // Response.json drops undefined keys: the payload arrives without `signups`, as from an older Health.
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...payload, health: { ...payload.health, signups: undefined }, daily: { ...payload.daily, signups: undefined } })));
  render(React.createElement(LinkClicksCard));
  await screen.findByTestId("link-clicks-health");
  expect(measure("link-clicks-summary", "signups")).toBe("Not available");
  expect(measure("link-clicks-health-stats", "signups")).toBe("Not available");
  expect(measure("link-clicks-health-stats", "signup-rate")).toBe("Sign up rate is not available right now.");
  expect(measure("link-clicks-health-stats", "conversion")).toBe("Conversion 12.9%");
  cleanup();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...payload, health: { ...payload.health, signups: null }, daily: { ...payload.daily, clicks: counts(0, 0, 0, 20), signups: counts(0, 0, 0, 21) } })));
  render(React.createElement(LinkClicksCard));
  await screen.findByTestId("link-clicks-health");
  expect(measure("link-clicks-health-stats", "signups")).toBe("Not available");
  pick("All time");
  expect(measure("link-clicks-daily-stats", "signup-rate")).toBe("Sign up rate 105.0%");
  expect(measure("link-clicks-summary", "signups")).toBe("Not available");
});

type Four = [number, number, number, number];
const adminEntry = (id: string, name: string, code: string, dailyCode: string | null, health: Four, daily: Four, orders: Four, signups: Four = [0, 0, 0, 0]) => ({
  id, name, code, dailyCode, status: "active",
  health: { clicks: counts(...health), orders: counts(...orders), signups: counts(...signups) },
  daily: { clicks: counts(...daily), orders: counts(0, 0, 0, 0), signups: counts(0, 0, 0, 0) },
});
const adminPayload = {
  ok: true, timeZone: "America/New_York", today: "2026-12-16", clicksAvailable: true, ordersAvailable: true, signupsAvailable: true,
  affiliates: [
    adminEntry("aff-1", "Gracie Test", "GRACIE15", "GRACIE10", [3, 40, 200, 1200], [0, 2, 9, 34], [1, 4, 18, 96], [1, 5, 40, 300]),
    adminEntry("aff-2", "Maya Rivera", "MAYA20", null, [10, 60, 150, 900], [5, 20, 100, 400], [0, 2, 30, 100], [0, 1, 10, 100]),
    adminEntry("aff-3", "Zed Zero", "ZED15", null, [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]),
  ],
};
const ADMIN_HEADERS = ["Affiliate", "Code", "Peptides clicks", "Supplements & Skincare clicks", "Total clicks", "Orders", "Conversion", "Sign ups", "Sign up rate"];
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
  // Sign ups (T42): totals = sum of rows through the same helper; the rate follows the conversion rule.
  expect(total("signups")).toBe("50");
  expect(total("signup-rate")).toBe("10.9%");
  expect(rowNames()).toEqual(["Maya Rivera", "Gracie Test", "Zed Zero"]);
  // Zero clicks in the period: the counts show, the rates read "No clicks yet" (never 0% or a blank; T56, as on IQON Health).
  const zed = [...screen.getByTestId("admin-link-clicks-rows").querySelectorAll("tr")][2];
  expect(zed.querySelector('[data-measure="totalClicks"]')?.textContent).toBe("0");
  expect(zed.querySelector('[data-measure="conversion"]')?.textContent).toBe("No clicks yet");
  expect(zed.querySelector('[data-measure="signups"]')?.textContent).toBe("0");
  expect(zed.querySelector('[data-measure="signupRate"]')?.textContent).toBe("No clicks yet");
  const gracieRow = [...screen.getByTestId("admin-link-clicks-rows").querySelectorAll("tr")][1];
  expect(gracieRow.querySelector('[data-measure="signups"]')?.textContent).toBe("40");
  expect(gracieRow.querySelector('[data-measure="signupRate"]')?.textContent).toBe("19.1%");
  expect(document.body.textContent).toContain("Since Dec 16, 2026");
  expect([...screen.getAllByRole("columnheader")].map((th) => th.textContent)).toEqual(ADMIN_HEADERS);
  expect(screen.getByRole("columnheader", { name: "Total clicks" }).getAttribute("aria-sort")).toBe("descending");
  expect(screen.getByTestId("admin-link-clicks-rows").querySelector("tr[data-highlight]")?.getAttribute("data-affiliate")).toBe("aff-1");
  const cards = screen.getByTestId("admin-link-clicks-cards").querySelectorAll("li");
  expect(cards).toHaveLength(3);
  expect(cards[0].textContent).toContain("Maya Rivera");
  expect(cards[0].textContent).toContain("Peptides150");
  expect(cards[0].textContent).toContain("Supplements & Skincare100");
  expect(cards[0].textContent).toContain("Total clicks250");
  expect(screen.getByTestId("link-clicks-export").getAttribute("href")).toBe("/api/affiliates/admin/link-clicks?format=csv&period=d30");
  expect(cards[1].textContent).toContain("Sign ups 40");
  expect(cards[1].textContent).toContain("Sign up rate 19.1%");
  fireEvent.click(within(screen.getByRole("columnheader", { name: "Peptides clicks" })).getByRole("button"));
  expect(rowNames()).toEqual(["Gracie Test", "Maya Rivera", "Zed Zero"]);
  // Sign ups and the sign up rate sort like the other numeric columns (zero-click affiliates stay last).
  fireEvent.click(within(screen.getByRole("columnheader", { name: "Sign ups" })).getByRole("button"));
  expect(screen.getByRole("columnheader", { name: "Sign ups" }).getAttribute("aria-sort")).toBe("descending");
  expect(rowNames()).toEqual(["Gracie Test", "Maya Rivera", "Zed Zero"]);
  fireEvent.click(within(screen.getByRole("columnheader", { name: "Sign up rate" })).getByRole("button"));
  fireEvent.click(within(screen.getByRole("columnheader", { name: "Sign up rate" })).getByRole("button"));
  expect(screen.getByRole("columnheader", { name: "Sign up rate" }).getAttribute("aria-sort")).toBe("ascending");
  expect(rowNames()).toEqual(["Maya Rivera", "Gracie Test", "Zed Zero"]);
  fireEvent.click(screen.getByRole("button", { name: "All time" }));
  expect(total("clicks")).toBe("2,534");
  expect(total("signups")).toBe("400");
  expect(total("signup-rate")).toBe("15.8%");
  expect(screen.getByTestId("link-clicks-export").getAttribute("href")).toBe("/api/affiliates/admin/link-clicks?format=csv&period=all");
  fireEvent.change(screen.getByLabelText("Search affiliates"), { target: { value: "gracie10" } });
  expect(rowNames()).toEqual(["Gracie Test"]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toMatch(/[–—]/);
  cleanup();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 403 })));
  render(React.createElement(AdminLinkClicksPage));
  expect((await screen.findByRole("alert")).textContent).toContain("not available right now");
  cleanup();
  // An older Health (no signups anywhere) and a Health whose sign up table failed both read "Not available", never 0.
  const older = { ...adminPayload, signupsAvailable: undefined };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...older, affiliates: older.affiliates.map((a) => ({ ...a, health: { clicks: a.health.clicks, orders: a.health.orders }, daily: { clicks: a.daily.clicks, orders: a.daily.orders } })) })));
  render(React.createElement(AdminLinkClicksPage));
  await screen.findByTestId("admin-link-clicks-rows");
  expect(total("signups")).toBe("Not available");
  expect(total("signup-rate")).toBe("Not available");
  expect([...screen.getByTestId("admin-link-clicks-rows").querySelectorAll('[data-measure="signups"]')].map((td) => td.textContent)).toEqual(["Not available", "Not available", "Not available"]);
  expect(screen.getByTestId("admin-link-clicks-rows").querySelector('[data-measure="signupRate"]')?.textContent).toBe("Not available");
  expect(total("conversion")).toBe("10.5%");
});

it("admin Link clicks view (T56, same as IQON Health): an affiliate with code orders but no clicks sorts by orders like anyone else; with nothing in the column it stays last", async () => {
  const withCodeOnly = {
    ...adminPayload,
    affiliates: [...adminPayload.affiliates, adminEntry("aff-4", "Ola Orders", "OLA15", null, [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 40, 40])],
  };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(withCodeOnly)));
  render(React.createElement(AdminLinkClicksPage));
  await screen.findByTestId("admin-link-clicks-rows");
  // Default sort (clicks): both zero-click affiliates sit at the bottom, by name.
  expect(rowNames()).toEqual(["Maya Rivera", "Gracie Test", "Ola Orders", "Zed Zero"]);
  fireEvent.click(within(screen.getByRole("columnheader", { name: "Orders" })).getByRole("button"));
  expect(screen.getByRole("columnheader", { name: "Orders" }).getAttribute("aria-sort")).toBe("descending");
  expect(rowNames()).toEqual(["Ola Orders", "Maya Rivera", "Gracie Test", "Zed Zero"]);
  fireEvent.click(within(screen.getByRole("columnheader", { name: "Orders" })).getByRole("button"));
  expect(rowNames()).toEqual(["Gracie Test", "Maya Rivera", "Ola Orders", "Zed Zero"]);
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

it("admin Link clicks view (T39, T56): totals = sum of rows for every period, exact counts, 'Click' for 1, conversion from the first click with no cap", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        ...adminPayload,
        affiliates: [
          // today: 2 clicks, 64 code orders (3,200.0%); d7: 1 click, 0 orders (0.0%); d30: 20 clicks 21 orders (105.0%); all: 20 clicks 20 orders.
          adminEntry("aff-1", "Gracie Test", "GRACIE15", "GRACIE10", [2, 1, 20, 20], [0, 0, 0, 0], [64, 0, 21, 20]),
          adminEntry("aff-2", "Maya Rivera", "MAYA20", null, [0, 0, 7, 12345], [0, 0, 6, 0], [0, 0, 1, 1234]),
        ],
      }),
    ),
  );
  render(React.createElement(AdminLinkClicksPage));
  await screen.findByTestId("admin-link-clicks-rows");
  const row = (name: string) => [...screen.getByTestId("admin-link-clicks-rows").querySelectorAll("tr")].find((tr) => tr.querySelector("td")?.textContent === name)!;
  const cell = (name: string, m: string) => row(name).querySelector(`[data-measure="${m}"]`)?.textContent;
  const sumRows = (m: string) => [...screen.getByTestId("admin-link-clicks-rows").querySelectorAll(`[data-measure="${m}"]`)].reduce((n, el) => n + Number(el.textContent!.replace(/,/g, "")), 0);
  const totalLabel = (name: string) => screen.getByTestId(`link-clicks-total-${name}`).querySelector("p")?.textContent;
  fireEvent.click(screen.getByRole("button", { name: "Today" }));
  expect(cell("Gracie Test", "totalClicks")).toBe("2");
  expect(cell("Gracie Test", "orders")).toBe("64");
  expect(cell("Gracie Test", "conversion")).toBe("3,200.0%");
  expect(cell("Maya Rivera", "conversion")).toBe("No clicks yet");
  expect(total("clicks")).toBe("2");
  expect(total("orders")).toBe("64");
  expect(total("conversion")).toBe("3,200.0%");
  // A rate past 100% keeps the numeral style like the counts.
  expect(screen.getByTestId("link-clicks-total-conversion").querySelector("[data-measure]")?.getAttribute("data-sentence")).toBeNull();
  expect(screen.getByTestId("link-clicks-total-clicks").querySelector("[data-measure]")?.getAttribute("data-sentence")).toBeNull();
  expect(screen.getByTestId("admin-link-clicks-cards").textContent).toContain("Orders 64");
  fireEvent.click(screen.getByRole("button", { name: "7 days" }));
  expect(total("clicks")).toBe("1");
  expect(totalLabel("clicks")).toBe("Unique click");
  expect(total("orders")).toBe("0");
  expect(totalLabel("orders")).toBe("Orders with their codes");
  expect(cell("Gracie Test", "totalClicks")).toBe("1");
  expect(cell("Gracie Test", "conversion")).toBe("0.0%");
  expect(total("conversion")).toBe("0.0%");
  fireEvent.click(screen.getByRole("button", { name: "30 days" }));
  expect(totalLabel("clicks")).toBe("Unique clicks");
  expect(cell("Gracie Test", "conversion")).toBe("105.0%"); // 21 orders on 20 clicks: codes typed at checkout count too
  expect(cell("Maya Rivera", "totalClicks")).toBe("13");
  expect(total("clicks")).toBe("33");
  expect(total("orders")).toBe("22");
  expect(total("conversion")).toBe("66.7%");
  fireEvent.click(screen.getByRole("button", { name: "All time" }));
  expect(cell("Gracie Test", "conversion")).toBe("100.0%");
  expect(cell("Maya Rivera", "totalClicks")).toBe("12,345");
  expect(cell("Maya Rivera", "conversion")).toBe("10.0%");
  expect(total("clicks")).toBe("12,365");
  expect(total("orders")).toBe("1,254");
  expect(total("conversion")).toBe("10.1%");
  for (const period of ["Today", "7 days", "30 days", "All time"]) {
    fireEvent.click(screen.getByRole("button", { name: period }));
    expect(Number(total("clicks")!.replace(/,/g, "")), period).toBe(sumRows("totalClicks"));
    expect(Number(total("orders")!.replace(/,/g, "")), period).toBe(sumRows("orders"));
    expect(sumRows("healthClicks") + sumRows("dailyClicks"), period).toBe(sumRows("totalClicks"));
  }
  expect(document.body.textContent).not.toMatch(/[–—]/);
  expect(document.body.textContent).toContain("Conversion is orders divided by unique clicks.");
  expect(document.body.textContent).not.toMatch(/20 clicks|Not enough clicks/);
  // No clicks at all: "No clicks yet" is set in the sentence style (no 28 px numeral wrap at 390 px).
  cleanup();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...adminPayload, affiliates: [adminEntry("aff-3", "Zed Zero", "ZED15", null, [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 2])] })));
  render(React.createElement(AdminLinkClicksPage));
  await screen.findByTestId("admin-link-clicks-rows");
  expect(total("conversion")).toBe("No clicks yet");
  expect(total("signup-rate")).toBe("No clicks yet");
  expect(screen.getByTestId("link-clicks-total-conversion").querySelector("[data-measure]")?.getAttribute("data-sentence")).toBe("true");
});
