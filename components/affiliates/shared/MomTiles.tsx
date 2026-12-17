"use client";
/**
 * Month over month tiles (T37): month to date against the same days last
 * month (New York) for clicks, orders with code, conversion, sales and
 * commission earned, as IQON Health preformatted them. The change is an up or
 * down arrow with "Up 12.5%" in this portal's neutral colors (never green or
 * red), sentence case. When there is nothing honest to compare against, the
 * tile says why in words: tracking started Dec 16, 2026, none last month, no
 * rate yet, not available.
 */
import { ArrowDown, ArrowUp } from "lucide-react";
import { changeText, changeValue, MEASURE_UNAVAILABLE, type MomReading, type MomSeries } from "@/lib/affiliate-link-trends";

export type { MomSeries } from "@/lib/affiliate-link-trends";

/** The one footnote under the tiles: an adjustment counts on its original order's day, so last month can still move. */
export const MOM_REFUND_NOTE = "Refunds can lower past months.";

export function MomChangeLine({ reading, className = "" }: { reading: MomReading; className?: string }) {
  const c = reading.change;
  if (c.kind !== "change") {
    return (
      <p className={`text-xs leading-4 text-[#64717a] ${className}`} data-change={c.kind}>
        {c.text}
      </p>
    );
  }
  // The conversion changes in percentage points ("Down 0.6 pts from 2.7%"), every other measure as a percent.
  const { value, unit } = changeValue(c);
  const Icon = value > 0 ? ArrowUp : value < 0 ? ArrowDown : null;
  return (
    <p className={`flex flex-wrap items-center gap-x-1.5 text-xs leading-4 ${className}`} data-change="change" data-percent={c.percent} data-points={c.points}>
      <span className="inline-flex items-center gap-0.5 font-medium text-[#20282c]">
        {Icon ? <Icon className="h-3 w-3" aria-hidden /> : null}
        {changeText(value, unit)}
      </span>
      <span className="text-[#64717a]">from {c.previousText}</span>
    </p>
  );
}

export function MomTile({ reading, testId }: { reading: MomReading; testId?: string }) {
  return (
    <div className="min-w-0" data-testid={testId} data-measure={reading.measure}>
      <p className="text-xs text-[#64717a]">{reading.label}</p>
      {reading.value === null ? (
        <p className="mt-2 text-xs leading-7 text-[#64717a]" data-unavailable="true">{MEASURE_UNAVAILABLE}</p>
      ) : (
        <p className="mt-2 font-mono text-xl font-medium leading-7 tabular-nums text-[#20282c]" data-value={reading.value}>{reading.value}</p>
      )}
      <MomChangeLine reading={reading} className="mt-1.5" />
    </div>
  );
}

export function MomTiles({
  mom,
  link,
  testId = "mom-tiles",
}: {
  /** undefined while loading, null when neither source answered. */
  mom: MomSeries | null | undefined;
  link: "combined" | "health" | "daily";
  testId?: string;
}) {
  if (mom === undefined) return <p role="status" className="text-xs leading-5 text-[#64717a]">Loading month over month…</p>;
  if (mom === null) return <p className="text-xs leading-5 text-[#64717a]" data-unavailable="true">Month over month is not available right now.</p>;
  const readings = link === "health" ? mom.health : link === "daily" ? (mom.daily ?? mom.combined) : mom.combined;
  return (
    <div data-testid={testId} data-link={link}>
      <div className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3 lg:grid-cols-5">
        {readings.map((r) => (
          <MomTile key={r.measure} reading={r} testId={`${testId}-${r.measure}`} />
        ))}
      </div>
      <p className="mt-4 text-xs leading-4 text-[#64717a]" data-testid={`${testId}-note`}>{MOM_REFUND_NOTE}</p>
    </div>
  );
}
