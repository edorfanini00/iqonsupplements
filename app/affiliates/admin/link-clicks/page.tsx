"use client";
/**
 * Admin "Link clicks" view (owner steer 3, 2026-12-16): every affiliate's
 * share-link clicks, sign ups (T42) and code orders broken down by affiliate. One period
 * switcher (Today / 7 days / 30 days / All time) drives the totals, the table
 * and the CSV export. Table: one row per affiliate (name, code, Peptides
 * clicks, Supplements & Skincare clicks, total clicks, orders, conversion,
 * sign ups, sign up rate),
 * default sort total clicks descending, every numeric column sortable,
 * search by name or code, affiliates with no clicks last, 50 rows per page.
 * On a phone each affiliate is a compact card (name and code, then the three
 * click numbers on one line). Data: GET /api/affiliates/admin/link-clicks
 * (relayed to IQON Health, which owns the counts and enforces admin only:
 * employees, Heart and affiliates get 403), all windows at once, so switching
 * the period never refetches. `?affiliate=<id>` highlights that affiliate's row
 * (the roster's total clicks link lands here).
 * T37: the totals section also draws every affiliate's daily clicks with the
 * conversion line (7 / 30 / 90 days, per link or combined) and the month
 * over month tiles. The table has a second view, "Month over month", whose
 * six columns (clicks, sign ups, orders with code, conversion, sales,
 * commission earned) sort by the change against the same days last month; opening a row
 * shows that affiliate's own trend and tiles (one lazy fetch per affiliate,
 * `?view=trend&affiliate=<id>`, relayed on the same path). Health computes
 * and preformats everything; an older Health shows the table as before.
 */
import { Fragment, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronUp, Download, MousePointerClick, Search } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/affiliates/shared/ui";
import { formatCount, PeriodStat, PeriodSwitcher } from "@/components/affiliates/shared/LinkClicksPeriod";
import { ClickTrendChart, LinkSelector, type LinkChoice } from "@/components/affiliates/shared/ClickTrendChart";
import { MomChangeLine, MomTiles } from "@/components/affiliates/shared/MomTiles";
import { asMomReadings, asMomSeries, asTrendSeries, MEASURE_UNAVAILABLE, MOM_MEASURES, type MomMeasure, type MomReading, type MomSeries, type TrendSeries } from "@/lib/affiliate-link-trends";
import {
  CONVERSION_DEFINITION,
  conversionLabel,
  conversionPercent,
  LINK_TRACKING_START_LABEL,
  signupRateLabel,
  signupRatePercent,
  sumCounts,
  DEFAULT_LINK_PERIOD,
  LINK_LABELS,
  type LinkPeriod,
  type WindowCounts,
} from "@/lib/affiliate-link-clicks";

/** `signups` (T42) is absent on an older Health payload and null when its table could not be read. */
type Counts = { clicks: WindowCounts | null; orders: WindowCounts | null; signups?: WindowCounts | null };
interface AffiliateEntry {
  id: string;
  name: string;
  code: string;
  dailyCode: string | null;
  status: string;
  health: Counts;
  daily: Counts;
  /** T37: both links combined, month to date vs the same days last month. Null on an older payload. */
  mom: MomReading[] | null;
}
interface Payload {
  timeZone: string;
  today: string;
  clicksAvailable: boolean;
  ordersAvailable: boolean;
  /** T42: false when the sign up table could not be read. Absent on an older payload. */
  signupsAvailable?: boolean;
  affiliates: AffiliateEntry[];
  /** T37: every affiliate combined; undefined when Health did not send them. */
  trend: TrendSeries | null | undefined;
  mom: MomSeries | null | undefined;
}
/** One affiliate's trend and tiles for the open row (`?view=trend&affiliate=<id>`). */
interface AffiliateTrends {
  trend: TrendSeries | null;
  mom: MomSeries | null;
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
  /** Orders per click (0 and up, can pass 1) when a rate is shown (conversionPercent rule), null with no clicks; sort key only. */
  conversion: number | null;
  signups: number | null;
  /** Sign ups per click under the same rule as conversion (from the first click, no cap), null otherwise; sort key only. */
  signupRate: number | null;
  mom: MomReading[] | null;
}

type PeriodSortKey = "healthClicks" | "dailyClicks" | "totalClicks" | "orders" | "conversion" | "signups" | "signupRate";
type MomSortKey = `mom:${MomMeasure}`;
type SortKey = PeriodSortKey | MomSortKey;
type TableView = "period" | "mom";
const PAGE_SIZE = 50;
const isMomKey = (key: SortKey): key is MomSortKey => key.startsWith("mom:");

const at = (c: WindowCounts | null, period: LinkPeriod) => (c ? c[period] : null);

function toRow(a: AffiliateEntry, period: LinkPeriod): Row {
  const healthClicks = at(a.health.clicks, period);
  const dailyClicks = at(a.daily.clicks, period);
  // The same helper the affiliate's own card uses, so a row here equals that affiliate's view.
  const totalClicks = sumCounts([a.health.clicks, a.daily.clicks], period);
  const orders = sumCounts([a.health.orders, a.daily.orders], period);
  const signups = sumCounts([a.health.signups ?? null, a.daily.signups ?? null], period);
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
    signups,
    signupRate: totalClicks === null || signups === null || signupRatePercent(totalClicks, signups) === null ? null : signups / totalClicks,
    mom: a.mom,
  };
}

/** The month over month change (percent) an affiliate shows for a measure, null when there is none to sort by. */
function momChangeOf(row: Pick<Row, "mom">, measure: MomMeasure): number | null {
  const reading = row.mom?.find((r) => r.measure === measure);
  return reading && reading.change.kind === "change" ? reading.change.percent : null;
}

const cell = (value: number | null) => (value === null ? "Not available" : formatCount(value));
const conversionText = (row: Row) => conversionLabel(row.totalClicks, row.orders);
const signupRateText = (row: Row) => signupRateLabel(row.totalClicks, row.signups);

type Sort = { key: SortKey; dir: "asc" | "desc" };

/**
 * Search by name or either code, sort by the chosen column. By period: affiliates without a click in this period
 * and nothing in the sorted column sit at the bottom, by name (orders count without a click, T56). Month over month: sorted by the change, affiliates with nothing to compare
 * (tracking started, none last month, not available) last, by name, whichever direction.
 */
function sortRows(rows: Row[], search: string, sort: Sort): Row[] {
  const q = search.trim().toLowerCase();
  const matched = q
    ? rows.filter((r) => r.name.toLowerCase().includes(q) || r.code.toLowerCase().includes(q) || (r.dailyCode ?? "").toLowerCase().includes(q))
    : rows;
  if (isMomKey(sort.key)) {
    const measure = sort.key.slice(4) as MomMeasure;
    const withChange = matched
      .map((r) => ({ r, change: momChangeOf(r, measure) }))
      .filter((x): x is { r: Row; change: number } => x.change !== null)
      .sort((x, y) => (sort.dir === "desc" ? y.change - x.change : x.change - y.change) || x.r.name.localeCompare(y.r.name))
      .map((x) => x.r);
    const noChange = matched.filter((r) => momChangeOf(r, measure) === null).sort((x, y) => x.name.localeCompare(y.name));
    return [...withChange, ...noChange];
  }
  const key = sort.key;
  const compare = (x: Row, y: Row) => {
    const a = x[key] ?? -1;
    const b = y[key] ?? -1;
    const diff = sort.dir === "desc" ? b - a : a - b;
    return diff || x.name.localeCompare(y.name);
  };
  // T56 (same rule as IQON Health): code orders count without a click, so an
  // affiliate with no clicks but orders sorts by them like anyone else; only a
  // row with no clicks and nothing in the sorted column drops to the bottom.
  const idle = (r: Row) => r.totalClicks === 0 && !r[key];
  const active = matched.filter((r) => !idle(r)).sort(compare);
  const rest = matched.filter(idle).sort((x, y) => x.name.localeCompare(y.name));
  return [...active, ...rest];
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
  const [view, setView] = useState<TableView>("period");
  const [totalsLink, setTotalsLink] = useState<LinkChoice>("combined");
  // The open row's panel: one fetch per affiliate, kept for the session (undefined = loading, null = failed).
  const [openId, setOpenId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, AffiliateTrends | null | undefined>>({});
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
        const body = (await r.json()) as Record<string, unknown>;
        if (controller.signal.aborted) return;
        const affiliates = (Array.isArray(body.affiliates) ? (body.affiliates as (Omit<AffiliateEntry, "mom"> & { mom?: unknown })[]) : []).map((a) => ({ ...a, mom: asMomReadings(a.mom) }));
        setData({ ...(body as unknown as Payload), affiliates, trend: asTrendSeries(body.trend), mom: asMomSeries(body.mom) });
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
    const signups = !data?.signupsAvailable ? null : sumCounts(data.affiliates.flatMap((a) => [a.health.signups ?? null, a.daily.signups ?? null]), period);
    return { clicks, orders, conversion: conversionLabel(clicks, orders), signups, signupRate: signupRateLabel(clicks, signups) };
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

  function switchView(next: TableView) {
    if (next === view) return;
    setView(next);
    setPage(0);
    setSort(next === "mom" ? { key: "mom:clicks", dir: "desc" } : { key: "totalClicks", dir: "desc" });
  }

  function toggleOpen(id: string) {
    const next = openId === id ? null : id;
    setOpenId(next);
    if (next && !(next in details)) {
      setDetails((d) => ({ ...d, [next]: undefined }));
      fetch(`/api/affiliates/admin/link-clicks?view=trend&affiliate=${encodeURIComponent(next)}`, { credentials: "include", cache: "no-store" })
        .then(async (r) => {
          if (!r.ok) throw new Error(String(r.status));
          const body = (await r.json()) as Record<string, unknown>;
          setDetails((d) => ({ ...d, [next]: { trend: asTrendSeries(body.trend) ?? null, mom: asMomSeries(body.mom) ?? null } }));
        })
        .catch(() => setDetails((d) => ({ ...d, [next]: null })));
    }
  }

  const exportHref = `/api/affiliates/admin/link-clicks?format=csv&period=${period}`;

  return (
    <div data-testid="admin-link-clicks">
      <PageHeader
        eyebrow="Affiliates"
        title="Link clicks"
        description={`Clicks on every affiliate's share links, the sign ups and orders that followed and the conversion, by period. ${LINK_TRACKING_START_LABEL}, when link tracking started from zero.`}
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
            <p className="mt-1 text-sm leading-5 text-[#64717a]">Both links, New York days. {LINK_TRACKING_START_LABEL}, when link tracking started: all time means since then. A person counts once per hour per link; link previews are not counted. Sign ups are new accounts created after arriving through a link, counted once each. {CONVERSION_DEFINITION}</p>
          </div>
          <PeriodSwitcher value={period} onChange={(p) => { setPeriod(p); setPage(0); }} className="lg:shrink-0" />
        </div>
        <div className="mt-6 grid grid-cols-2 gap-4 sm:flex sm:gap-12" data-testid="link-clicks-totals" data-period={period}>
          <PeriodStat label="Unique clicks" labelOne="Unique click" value={data ? totals.clicks : null} measure="clicks" testId="link-clicks-total-clicks" />
          <PeriodStat label="Orders with their codes" labelOne="Order with their codes" value={data ? totals.orders : null} measure="orders" testId="link-clicks-total-orders" />
          <PeriodStat label="Conversion" value={data ? totals.conversion : null} measure="conversion" testId="link-clicks-total-conversion" />
          <PeriodStat label="Sign ups" labelOne="Sign up" value={data ? totals.signups : null} measure="signups" testId="link-clicks-total-signups" />
          <PeriodStat label="Sign up rate" value={data ? totals.signupRate : null} measure="signup-rate" testId="link-clicks-total-signup-rate" />
        </div>
        {data && data.trend !== undefined ? (
          <div className="mt-8 border-t border-[#20282c]/10 pt-6" data-testid="admin-link-clicks-trend">
            <h3 className="text-sm font-medium leading-5 text-[#20282c]">Daily clicks, all affiliates</h3>
            <p className="mt-1 mb-4 text-xs leading-4 text-[#64717a]">Clicks per day on every affiliate&apos;s links. Switch to Conversion for orders per click.</p>
            <ClickTrendChart trend={data.trend} hasDaily link={totalsLink} onLinkChange={setTotalsLink} testId="admin-click-trend" />
          </div>
        ) : null}
        {data && data.mom !== undefined ? (
          <div className="mt-8 border-t border-[#20282c]/10 pt-6" data-testid="admin-link-clicks-mom">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <h3 className="text-sm font-medium leading-5 text-[#20282c]">Month over month, all affiliates</h3>
                <p className="mt-1 text-xs leading-4 text-[#64717a]" data-testid="admin-link-clicks-mom-caption">
                  {data.mom ? `${data.mom.caption}, New York time.` : "Month to date against the same days last month."}
                </p>
              </div>
              <LinkSelector value={totalsLink} onChange={setTotalsLink} hasDaily label="Month over month link" />
            </div>
            <div className="mt-5">
              <MomTiles mom={data.mom} link={totalsLink} testId="admin-mom-tiles" />
            </div>
          </div>
        ) : null}
      </section>

      <section className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative sm:max-w-md sm:flex-1">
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
        <div role="group" aria-label="Table view" data-testid="admin-link-clicks-view" className="grid grid-cols-2 gap-1 rounded-full bg-[#20282c]/[0.06] p-1 sm:inline-flex sm:shrink-0">
          {([["period", "By period"], ["mom", "Month over month"]] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              data-view={key}
              onClick={() => switchView(key)}
              className={`rounded-full px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors sm:px-3.5 ${view === key ? "bg-[#20282c] text-white" : "text-[#64717a] hover:text-[#20282c]"}`}
            >
              {label}
            </button>
          ))}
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
                <button
                  type="button"
                  onClick={() => toggleOpen(r.id)}
                  aria-expanded={openId === r.id}
                  aria-label={`${openId === r.id ? "Hide" : "Show"} ${r.name} trend`}
                  className="flex w-full items-baseline justify-between gap-3 text-left"
                >
                  <span className="min-w-0 truncate text-sm font-medium text-[#20282c]">{r.name}</span>
                  <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-xs text-[#64717a]">
                    {r.code}
                    {openId === r.id ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
                  </span>
                </button>
                {view === "period" ? (
                  <>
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
                    <p className="mt-1.5 text-xs text-[#64717a]" data-measure="card-signups">
                      {r.signups === 1 ? "Sign up" : "Sign ups"} <span className="font-mono tabular-nums text-[#20282c]">{cell(r.signups)}</span>
                      <span className="mx-2">·</span>
                      Sign up rate <span className="font-mono tabular-nums text-[#20282c]">{signupRateText(r)}</span>
                    </p>
                  </>
                ) : (
                  <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-4" data-testid="admin-link-clicks-card-mom">
                    {MOM_MEASURES.map((m) => {
                      const reading = r.mom?.find((x) => x.measure === m.key) ?? null;
                      return (
                        <div key={m.key} className="min-w-0" data-measure={`mom:${m.key}`}>
                          <p className="text-xs leading-4 text-[#64717a]">{m.label}</p>
                          <MomValue value={reading?.value ?? null} className="mt-1" />
                          {reading ? <MomChangeLine reading={reading} className="mt-0.5" /> : null}
                        </div>
                      );
                    })}
                  </div>
                )}
                {openId === r.id ? <AffiliatePanel name={r.name} detail={details[r.id]} testId={`admin-link-clicks-panel-${r.id}`} /> : null}
              </li>
            ))}
          </ul>
          {/* Desktop: the table. */}
          <div className="hidden lg:block glass-surface rounded-lg overflow-x-auto">
            <table className="w-full text-sm" data-testid="admin-link-clicks-table">
              <thead>
                <tr className="border-b border-[#20282c]/10">
                  <Th>Affiliate</Th>
                  <Th>Code</Th>
                  {view === "period" ? (
                    <>
                      <SortTh label={`${LINK_LABELS.health.label} clicks`} sortKey="healthClicks" sort={sort} onSort={toggleSort} />
                      <SortTh label={`${LINK_LABELS.daily.label} clicks`} sortKey="dailyClicks" sort={sort} onSort={toggleSort} />
                      <SortTh label="Total clicks" sortKey="totalClicks" sort={sort} onSort={toggleSort} />
                      <SortTh label="Orders" sortKey="orders" sort={sort} onSort={toggleSort} />
                      <SortTh label="Conversion" sortKey="conversion" sort={sort} onSort={toggleSort} />
                      <SortTh label="Sign ups" sortKey="signups" sort={sort} onSort={toggleSort} />
                      <SortTh label="Sign up rate" sortKey="signupRate" sort={sort} onSort={toggleSort} />
                    </>
                  ) : (
                    MOM_MEASURES.map((m) => <SortTh key={m.key} label={m.label} sortKey={`mom:${m.key}`} sort={sort} onSort={toggleSort} />)
                  )}
                </tr>
              </thead>
              <tbody data-testid="admin-link-clicks-rows">
                {visible.map((r) => (
                  <Fragment key={r.id}>
                  <tr
                    ref={r.id === highlightId ? (el) => { highlightRowRef.current = el; } : undefined}
                    data-affiliate={r.id}
                    data-highlight={r.id === highlightId || undefined}
                    data-open={openId === r.id || undefined}
                    className={`border-b border-[#20282c]/5 last:border-0 ${r.id === highlightId ? "border-l-4 border-l-[#20282c] bg-[#20282c]/[0.10]" : ""}`}
                  >
                    <td className="py-4 px-3 font-medium text-[#20282c]">
                      <button
                        type="button"
                        onClick={() => toggleOpen(r.id)}
                        aria-expanded={openId === r.id}
                        aria-label={`${openId === r.id ? "Hide" : "Show"} ${r.name} trend`}
                        className="inline-flex items-center gap-1.5 text-left transition-colors hover:text-[#20282c]/70"
                      >
                        {r.name}
                        {openId === r.id ? <ChevronUp className="h-3.5 w-3.5 text-[#64717a]" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5 text-[#64717a]" aria-hidden />}
                      </button>
                    </td>
                    <td className="py-4 px-3">
                      <span className="inline-flex items-center font-mono text-xs px-2.5 py-1 rounded-full bg-[#20282c]/5 border border-[#20282c]/10">{r.code}</span>
                      {r.dailyCode && r.dailyCode !== r.code ? (
                        <span className="ml-2 inline-flex items-center font-mono text-xs px-2.5 py-1 rounded-full bg-[#20282c]/5 border border-[#20282c]/10">{r.dailyCode}</span>
                      ) : null}
                    </td>
                    {view === "period" ? (
                      <>
                        <Td value={r.healthClicks} measure="healthClicks" />
                        <Td value={r.dailyClicks} measure="dailyClicks" />
                        <Td value={r.totalClicks} measure="totalClicks" strong />
                        <Td value={r.orders} measure="orders" />
                        <td className="py-4 px-3 text-right font-mono tabular-nums text-[#64717a]" data-measure="conversion">{conversionText(r)}</td>
                        <Td value={r.signups} measure="signups" />
                        <td className="py-4 px-3 text-right font-mono tabular-nums text-[#64717a]" data-measure="signupRate">{signupRateText(r)}</td>
                      </>
                    ) : (
                      MOM_MEASURES.map((m) => <MomTd key={m.key} reading={r.mom?.find((x) => x.measure === m.key) ?? null} measure={m.key} />)
                    )}
                  </tr>
                  {openId === r.id ? (
                    <tr data-panel={r.id} className="border-b border-[#20282c]/5 last:border-0">
                      <td colSpan={9} className="px-3 pb-6 pt-1">
                        <AffiliatePanel name={r.name} detail={details[r.id]} testId={`admin-link-clicks-panel-${r.id}`} />
                      </td>
                    </tr>
                  ) : null}
                  </Fragment>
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
  return <th scope="col" className="py-3.5 px-3 text-left text-xs font-medium text-[#64717a]">{children}</th>;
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
    <th scope="col" aria-sort={active ? (sort.dir === "desc" ? "descending" : "ascending") : "none"} className="py-3.5 px-3 text-right text-xs font-medium text-[#64717a]">
      <button type="button" onClick={() => onSort(sortKey)} className={`inline-flex items-center gap-1.5 whitespace-nowrap transition-colors hover:text-[#20282c] ${active ? "text-[#20282c]" : ""}`}>
        {label}
        <Icon className="h-3 w-3" />
      </button>
    </th>
  );
}

/**
 * A month to date figure in the roster: a numeral in the mono style, a
 * sentence ("No clicks yet") in the sentence style so it stays on one
 * line in the two-column phone card, "Not available" muted.
 */
function MomValue({ value, className = "" }: { value: string | null; className?: string }) {
  if (value === null) return <p className={`text-xs leading-5 text-[#64717a] ${className}`} data-unavailable="true">{MEASURE_UNAVAILABLE}</p>;
  if (!/\d/.test(value)) return <p className={`text-xs font-medium leading-5 text-[#20282c] ${className}`} data-sentence="true">{value}</p>;
  return <p className={`font-mono text-sm font-medium leading-5 tabular-nums text-[#20282c] ${className}`}>{value}</p>;
}

/** Month over month cell: the month to date figure with the change beneath it. */
function MomTd({ reading, measure }: { reading: MomReading | null; measure: MomMeasure }) {
  return (
    <td className="py-3 px-3 text-right align-top" data-measure={`mom:${measure}`}>
      {reading === null || reading.value === null ? (
        <span className="text-xs text-[#64717a]">{MEASURE_UNAVAILABLE}</span>
      ) : (
        <>
          <MomValue value={reading.value} />
          <MomChangeLine reading={reading} className="mt-1 justify-end" />
        </>
      )}
    </td>
  );
}

/** The open row: one affiliate's daily clicks with conversion and their month over month tiles, per link or combined. */
function AffiliatePanel({ name, detail, testId }: { name: string; detail: AffiliateTrends | null | undefined; testId: string }) {
  const [link, setLink] = useState<LinkChoice>("combined");
  const hasDaily = !!detail?.trend?.daily || !!detail?.mom?.daily;
  return (
    <div className="mt-4 border-t border-[#20282c]/10 pt-4 sm:rounded-lg sm:border sm:bg-white/60 sm:p-5" data-testid={testId} aria-label={`${name} trend`}>
      {detail === undefined ? (
        <p role="status" className="text-xs leading-5 text-[#64717a]">Loading {name}&apos;s trend…</p>
      ) : detail === null ? (
        <p role="alert" className="text-xs leading-5 text-[#64717a]">{name}&apos;s trend is not available right now.</p>
      ) : (
        <>
          <h3 className="text-sm font-medium leading-5 text-[#20282c]">{name}: daily clicks</h3>
          <div className="mt-3">
            <ClickTrendChart trend={detail.trend} hasDaily={hasDaily} link={link} onLinkChange={setLink} testId={`${testId}-trend`} />
          </div>
          <h3 className="mt-6 text-sm font-medium leading-5 text-[#20282c]">{name}: month over month</h3>
          {detail.mom ? <p className="mt-1 text-xs leading-4 text-[#64717a]">{detail.mom.caption}, New York time.</p> : null}
          <div className="mt-4">
            <MomTiles mom={detail.mom} link={hasDaily ? link : "health"} testId={`${testId}-mom`} />
          </div>
        </>
      )}
    </div>
  );
}

function Td({ value, measure, strong }: { value: number | null; measure: string; strong?: boolean }) {
  return (
    <td className={`py-4 px-3 text-right font-mono tabular-nums ${strong ? "text-[#20282c]" : "text-[#64717a]"}`} data-measure={measure}>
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
