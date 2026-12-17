"use client";
/**
 * Admin "Link clicks" view (owner steer 3, 2026-12-16): every affiliate's
 * share-link clicks and code orders broken down by affiliate. One period
 * switcher (Today / 7 days / 30 days / All time) drives the totals, the table
 * and the CSV export. Table: one row per affiliate (name, code, Peptides
 * clicks, Supplements & Skincare clicks, total clicks, orders, conversion),
 * default sort total clicks descending, every numeric column sortable,
 * search by name or code, affiliates with no clicks last, 50 rows per page.
 * On a phone each affiliate is a compact card (name and code, then the three
 * click numbers on one line). Data: GET /api/affiliates/admin/link-clicks
 * (relayed to IQON Health, which owns the counts and enforces admin only:
 * employees, Heart and affiliates get 403), all windows at once, so switching
 * the period never refetches. `?affiliate=<id>` highlights that affiliate's row
 * (the roster's total clicks link lands here).
 */
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, ArrowUpDown, Download, MousePointerClick, Search } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/affiliates/shared/ui";
import { formatCount, PeriodStat, PeriodSwitcher } from "@/components/affiliates/shared/LinkClicksPeriod";
import {
  conversionLabel,
  conversionPercent,
  LINK_TRACKING_START_LABEL,
  sumCounts,
  DEFAULT_LINK_PERIOD,
  LINK_LABELS,
  type LinkPeriod,
  type WindowCounts,
} from "@/lib/affiliate-link-clicks";

type Counts = { clicks: WindowCounts | null; orders: WindowCounts | null };
interface AffiliateEntry {
  id: string;
  name: string;
  code: string;
  dailyCode: string | null;
  status: string;
  health: Counts;
  daily: Counts;
}
interface Payload {
  timeZone: string;
  today: string;
  clicksAvailable: boolean;
  ordersAvailable: boolean;
  affiliates: AffiliateEntry[];
}

interface Row {
  id: string;
  name: string;
  code: string;
  dailyCode: string | null;
  healthClicks: number | null;
  dailyClicks: number | null;
  totalClicks: number | null;
  orders: number | null;
  /** Orders per click (0..1) when a rate is shown (conversionPercent rule), null otherwise; sort key only. */
  conversion: number | null;
}

type SortKey = "healthClicks" | "dailyClicks" | "totalClicks" | "orders" | "conversion";
const PAGE_SIZE = 50;

const at = (c: WindowCounts | null, period: LinkPeriod) => (c ? c[period] : null);

function toRow(a: AffiliateEntry, period: LinkPeriod): Row {
  const healthClicks = at(a.health.clicks, period);
  const dailyClicks = at(a.daily.clicks, period);
  // The same helper the affiliate's own card uses, so a row here equals that affiliate's view.
  const totalClicks = sumCounts([a.health.clicks, a.daily.clicks], period);
  const orders = sumCounts([a.health.orders, a.daily.orders], period);
  return {
    id: a.id,
    name: a.name,
    code: a.code,
    dailyCode: a.dailyCode,
    healthClicks,
    dailyClicks,
    totalClicks,
    orders,
    conversion: totalClicks === null || orders === null || conversionPercent(totalClicks, orders) === null ? null : orders / totalClicks,
  };
}

const cell = (value: number | null) => (value === null ? "Not available" : formatCount(value));
const conversionText = (row: Row) => conversionLabel(row.totalClicks, row.orders);

type Sort = { key: SortKey; dir: "asc" | "desc" };

/** Search by name or either code, sort by the chosen column; affiliates without a click in this period always sit at the bottom, by name. */
function sortRows(rows: Row[], search: string, sort: Sort): Row[] {
  const q = search.trim().toLowerCase();
  const matched = q
    ? rows.filter((r) => r.name.toLowerCase().includes(q) || r.code.toLowerCase().includes(q) || (r.dailyCode ?? "").toLowerCase().includes(q))
    : rows;
  const compare = (x: Row, y: Row) => {
    const a = x[sort.key] ?? -1;
    const b = y[sort.key] ?? -1;
    const diff = sort.dir === "desc" ? b - a : a - b;
    return diff || x.name.localeCompare(y.name);
  };
  const withClicks = matched.filter((r) => r.totalClicks === null || r.totalClicks > 0).sort(compare);
  const noClicks = matched.filter((r) => r.totalClicks === 0).sort((x, y) => x.name.localeCompare(y.name));
  return [...withClicks, ...noClicks];
}

export default function AdminLinkClicksPage() {
  // useSearchParams needs a Suspense boundary for the static shell (same pattern as the admin orders page).
  return (
    <Suspense fallback={null}>
      <AdminLinkClicksView />
    </Suspense>
  );
}

function AdminLinkClicksView() {
  const [data, setData] = useState<Payload | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [period, setPeriod] = useState<LinkPeriod>(DEFAULT_LINK_PERIOD);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>({ key: "totalClicks", dir: "desc" });
  const [page, setPage] = useState(0);
  // The roster links here with ?affiliate=<id>. Read through the router so a client-side navigation
  // (the roster's Link) highlights too, not only a hard load (T32 review B finding 1).
  const highlightId = useSearchParams().get("affiliate");
  // One ref per rendering: the phone card (below lg) and the table row (lg and up). Only one of them is laid out.
  const highlightCardRef = useRef<HTMLElement | null>(null);
  const highlightRowRef = useRef<HTMLElement | null>(null);
  const scrolledFor = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/affiliates/admin/link-clicks", { credentials: "include", cache: "no-store", signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const body = (await r.json()) as Payload;
        if (controller.signal.aborted) return;
        const affiliates = Array.isArray(body.affiliates) ? body.affiliates : [];
        setData({ ...body, affiliates });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError(true);
      });
    return () => controller.abort();
  }, []);

  // Open the page that holds the highlighted affiliate (default period, sort and no search at load),
  // once the data is here and whenever the highlighted affiliate changes. Derived during render
  // (React's "adjust state when a prop changes" pattern) rather than in an effect.
  const highlightPage = useMemo(() => {
    if (!data || !highlightId) return null;
    const index = sortRows(data.affiliates.map((a) => toRow(a, DEFAULT_LINK_PERIOD)), "", { key: "totalClicks", dir: "desc" }).findIndex((r) => r.id === highlightId);
    return index >= 0 ? Math.floor(index / PAGE_SIZE) : null;
  }, [data, highlightId]);
  const highlightKey = data && highlightId ? highlightId : null;
  const [jumpedFor, setJumpedFor] = useState<string | null>(null);
  if (jumpedFor !== highlightKey) {
    setJumpedFor(highlightKey);
    if (highlightPage !== null) setPage(highlightPage);
  }

  const rows = useMemo(() => (data ? data.affiliates.map((a) => toRow(a, period)) : []), [data, period]);

  const totals = useMemo(() => {
    // Totals are the sum of the rows through the same helper, so totals = rows = CSV = each affiliate's own view.
    const clicks = !data?.clicksAvailable ? null : sumCounts(data.affiliates.flatMap((a) => [a.health.clicks, a.daily.clicks]), period);
    const orders = !data?.ordersAvailable ? null : sumCounts(data.affiliates.flatMap((a) => [a.health.orders, a.daily.orders]), period);
    return { clicks, orders, conversion: conversionLabel(clicks, orders) };
  }, [data, period]);

  const sorted = useMemo(() => sortRows(rows, search, sort), [rows, search, sort]);

  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const current = Math.min(page, pageCount - 1);
  const visible = sorted.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE);

  // Scroll to the highlighted affiliate's row once it is on the page (once per highlighted affiliate).
  useEffect(() => {
    if (!data || !highlightId || scrolledFor.current === highlightId) return;
    const rendered = [highlightCardRef.current, highlightRowRef.current].filter((el): el is HTMLElement => !!el);
    // Scroll the one the viewport shows (a display:none row would not move the page); jsdom reports no rects, so fall back to the first.
    const target = rendered.find((el) => el.getClientRects().length > 0) ?? rendered[0];
    if (!target) return;
    target.scrollIntoView({ block: "center" });
    scrolledFor.current = highlightId;
  }, [data, highlightId, current]);

  function toggleSort(key: SortKey) {
    setPage(0);
    setSort((s) => (s.key === key ? { key, dir: s.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" }));
  }

  const exportHref = `/api/affiliates/admin/link-clicks?format=csv&period=${period}`;

  return (
    <div data-testid="admin-link-clicks">
      <PageHeader
        eyebrow="Affiliates"
        title="Link clicks"
        description={`Clicks on every affiliate's share links, the orders placed with their codes and the conversion, by period. ${LINK_TRACKING_START_LABEL}, when link tracking started from zero.`}
        actions={
          <a
            href={exportHref}
            download={`link-clicks-${period}.csv`}
            data-testid="link-clicks-export"
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap glass-surface rounded-full px-4 py-2.5 text-xs font-medium text-[#20282c] hover:bg-white/80 transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </a>
        }
      />

      <section className="glass-surface rounded-lg p-5 md:p-7 mb-6" aria-label="Totals">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <h2 className="text-sm font-medium leading-5 text-[#20282c]">All affiliates</h2>
            <p className="mt-1 text-sm leading-5 text-[#64717a]">Both links, New York days. {LINK_TRACKING_START_LABEL}, when link tracking started: all time means since then. Repeat clicks within 30 minutes and link previews are not counted. Conversion shows from 20 clicks.</p>
          </div>
          <PeriodSwitcher value={period} onChange={(p) => { setPeriod(p); setPage(0); }} className="lg:shrink-0" />
        </div>
        <div className="mt-6 grid grid-cols-2 gap-4 sm:flex sm:gap-12" data-testid="link-clicks-totals" data-period={period}>
          <PeriodStat label="Clicks" labelOne="Click" value={data ? totals.clicks : null} measure="clicks" testId="link-clicks-total-clicks" />
          <PeriodStat label="Orders with their codes" labelOne="Order with their codes" value={data ? totals.orders : null} measure="orders" testId="link-clicks-total-orders" />
          <PeriodStat label="Conversion" value={data ? totals.conversion : null} measure="conversion" testId="link-clicks-total-conversion" />
        </div>
      </section>

      <section className="mb-5">
        <div className="relative sm:max-w-md">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#64717a]" />
          <input
            type="search"
            aria-label="Search affiliates"
            placeholder="Search by name or code"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(0); }}
            className="w-full glass-surface rounded-full pl-10 pr-4 py-2.5 text-sm placeholder:text-[#64717a] focus:outline-none focus:ring-2 focus:ring-[#20282c]/15"
          />
        </div>
      </section>

      {loadError ? (
        <p role="alert" className="glass-surface rounded-lg p-6 text-sm text-[#64717a]">Link clicks are not available right now. Refresh to try again.</p>
      ) : !data ? (
        <p role="status" className="glass-surface rounded-lg p-6 text-sm text-[#64717a]">Loading link clicks…</p>
      ) : sorted.length === 0 ? (
        <EmptyState icon={MousePointerClick} title={search ? "No matches" : "No affiliates yet"} description={search ? "Try a different name or code." : undefined} />
      ) : (
        <>
          {!data.clicksAvailable ? (
            <p role="alert" className="mb-4 rounded-md border border-[#20282c]/10 bg-[#20282c]/5 p-3 text-sm text-[#64717a]">Click counts are not available right now.</p>
          ) : null}
          {/* Phone and tablet: one compact card per affiliate. */}
          <ul className="grid grid-cols-1 gap-3 lg:hidden" data-testid="admin-link-clicks-cards">
            {visible.map((r) => (
              <li
                key={r.id}
                ref={r.id === highlightId ? (el) => { highlightCardRef.current = el; } : undefined}
                data-affiliate={r.id}
                data-highlight={r.id === highlightId || undefined}
                className={`rounded-lg border border-[#20282c]/10 p-5 ${r.id === highlightId ? "border-l-4 border-l-[#20282c] bg-[#20282c]/[0.10]" : "bg-white/70"}`}
              >
                <div className="flex items-baseline justify-between gap-3">
                  <p className="min-w-0 truncate text-sm font-medium text-[#20282c]">{r.name}</p>
                  <p className="shrink-0 font-mono text-xs text-[#64717a]">{r.code}</p>
                </div>
                <div className="mt-4 grid grid-cols-3 gap-3">
                  <CardStat label={LINK_LABELS.health.label} value={r.healthClicks} />
                  <CardStat label={LINK_LABELS.daily.label} value={r.dailyClicks} />
                  <CardStat label="Total clicks" value={r.totalClicks} />
                </div>
                <p className="mt-3 text-xs text-[#64717a]">
                  {r.orders === 1 ? "Order" : "Orders"} <span className="font-mono tabular-nums text-[#20282c]">{cell(r.orders)}</span>
                  <span className="mx-2">·</span>
                  Conversion <span className="font-mono tabular-nums text-[#20282c]">{conversionText(r)}</span>
                </p>
              </li>
            ))}
          </ul>
          {/* Desktop: the table. */}
          <div className="hidden lg:block glass-surface rounded-lg overflow-hidden">
            <table className="w-full text-sm" data-testid="admin-link-clicks-table">
              <thead>
                <tr className="border-b border-[#20282c]/10">
                  <Th>Affiliate</Th>
                  <Th>Code</Th>
                  <SortTh label={`${LINK_LABELS.health.label} clicks`} sortKey="healthClicks" sort={sort} onSort={toggleSort} />
                  <SortTh label={`${LINK_LABELS.daily.label} clicks`} sortKey="dailyClicks" sort={sort} onSort={toggleSort} />
                  <SortTh label="Total clicks" sortKey="totalClicks" sort={sort} onSort={toggleSort} />
                  <SortTh label="Orders" sortKey="orders" sort={sort} onSort={toggleSort} />
                  <SortTh label="Conversion" sortKey="conversion" sort={sort} onSort={toggleSort} />
                </tr>
              </thead>
              <tbody data-testid="admin-link-clicks-rows">
                {visible.map((r) => (
                  <tr
                    key={r.id}
                    ref={r.id === highlightId ? (el) => { highlightRowRef.current = el; } : undefined}
                    data-affiliate={r.id}
                    data-highlight={r.id === highlightId || undefined}
                    className={`border-b border-[#20282c]/5 last:border-0 ${r.id === highlightId ? "border-l-4 border-l-[#20282c] bg-[#20282c]/[0.10]" : ""}`}
                  >
                    <td className="py-4 px-5 font-medium text-[#20282c]">{r.name}</td>
                    <td className="py-4 px-5">
                      <span className="inline-flex items-center font-mono text-xs px-2.5 py-1 rounded-full bg-[#20282c]/5 border border-[#20282c]/10">{r.code}</span>
                      {r.dailyCode && r.dailyCode !== r.code ? (
                        <span className="ml-2 inline-flex items-center font-mono text-xs px-2.5 py-1 rounded-full bg-[#20282c]/5 border border-[#20282c]/10">{r.dailyCode}</span>
                      ) : null}
                    </td>
                    <Td value={r.healthClicks} measure="healthClicks" />
                    <Td value={r.dailyClicks} measure="dailyClicks" />
                    <Td value={r.totalClicks} measure="totalClicks" strong />
                    <Td value={r.orders} measure="orders" />
                    <td className="py-4 px-5 text-right font-mono tabular-nums text-[#64717a]" data-measure="conversion">{conversionText(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {sorted.length > PAGE_SIZE ? (
            <nav className="mt-4 flex items-center justify-between gap-4 text-xs text-[#64717a]" aria-label="Pages" data-testid="admin-link-clicks-pages">
              <p>
                Showing {formatCount(current * PAGE_SIZE + 1)} to {formatCount(Math.min(sorted.length, (current + 1) * PAGE_SIZE))} of {formatCount(sorted.length)}
              </p>
              <div className="flex gap-2">
                <PageButton disabled={current === 0} onClick={() => setPage(current - 1)}>Previous</PageButton>
                <PageButton disabled={current >= pageCount - 1} onClick={() => setPage(current + 1)}>Next</PageButton>
              </div>
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}

/** Label may wrap to two lines ("Supplements & Skincare" at 320); the three numbers still share one baseline. */
function CardStat({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="flex min-w-0 flex-col">
      <p className="text-xs leading-4 text-[#64717a]">{label}</p>
      <p className="mt-auto pt-1 font-mono text-sm font-medium tabular-nums text-[#20282c]">{cell(value)}</p>
    </div>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return <th scope="col" className="py-3.5 px-5 text-left text-xs font-medium text-[#64717a]">{children}</th>;
}

function SortTh({
  label,
  sortKey,
  sort,
  onSort,
}: {
  label: string;
  sortKey: SortKey;
  sort: Sort;
  onSort: (key: SortKey) => void;
}) {
  const active = sort.key === sortKey;
  const Icon = active ? (sort.dir === "desc" ? ArrowDown : ArrowUp) : ArrowUpDown;
  return (
    <th scope="col" aria-sort={active ? (sort.dir === "desc" ? "descending" : "ascending") : "none"} className="py-3.5 px-5 text-right text-xs font-medium text-[#64717a]">
      <button type="button" onClick={() => onSort(sortKey)} className={`inline-flex items-center gap-1.5 whitespace-nowrap transition-colors hover:text-[#20282c] ${active ? "text-[#20282c]" : ""}`}>
        {label}
        <Icon className="h-3 w-3" />
      </button>
    </th>
  );
}

function Td({ value, measure, strong }: { value: number | null; measure: string; strong?: boolean }) {
  return (
    <td className={`py-4 px-5 text-right font-mono tabular-nums ${strong ? "text-[#20282c]" : "text-[#64717a]"}`} data-measure={measure}>
      {value === null ? <span className="font-sans text-xs">Not available</span> : formatCount(value)}
    </td>
  );
}

function PageButton({ disabled, onClick, children }: { disabled: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className="rounded-full glass-surface px-4 py-2 text-xs font-medium text-[#20282c] transition-colors hover:bg-white/80 disabled:cursor-not-allowed disabled:opacity-40">
      {children}
    </button>
  );
}
