"use client";
/**
 * Period switcher and big-number stat shared by the affiliate "Your links"
 * card and the admin "Link clicks" view (owner steer 2026-12-16): one
 * segmented control Today / 7 days / 30 days / All time drives every number on
 * the page, and every number reads as a large tabular figure under a small
 * sentence-case label. Three text sizes only: 28px numbers, 14px titles,
 * 12px labels and secondary text. Same anatomy as IQON Health, this portal's
 * palette (#20282c text, #64717a muted, rounded-lg surfaces).
 */
import { formatCount, LINK_PERIODS, MEASURE_UNAVAILABLE, type LinkPeriod } from "@/lib/affiliate-link-clicks";

export { formatCount };

export function PeriodSwitcher({ value, onChange, className = "" }: { value: LinkPeriod; onChange: (next: LinkPeriod) => void; className?: string }) {
  return (
    <div role="group" aria-label="Period" data-testid="period-switcher" className={`grid grid-cols-4 gap-1 rounded-full bg-[#20282c]/[0.06] p-1 sm:inline-flex ${className}`}>
      {LINK_PERIODS.map((p) => {
        const active = p.key === value;
        return (
          <button
            key={p.key}
            type="button"
            aria-pressed={active}
            data-period={p.key}
            onClick={() => onChange(p.key)}
            className={`rounded-full px-2 py-1.5 text-xs font-medium whitespace-nowrap transition-colors sm:px-3.5 ${active ? "bg-[#20282c] text-white" : "text-[#64717a] hover:text-[#20282c]"}`}
          >
            {p.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * One labelled figure. `value` null means the counter could not be read: the slot says so in words (never a made-up 0,
 * never a dash). With `labelOne` the label agrees with an exact count of 1 ("Click" over "1", not "Clicks").
 */
export function PeriodStat({ label, labelOne, value, measure, testId, className = "" }: { label: string; labelOne?: string; value: number | string | null; measure: string; testId?: string; className?: string }) {
  return (
    <div className={`min-w-0 ${className}`} data-testid={testId}>
      <p className="text-xs text-[#64717a]">{labelOne !== undefined && value === 1 ? labelOne : label}</p>
      {value === null || value === MEASURE_UNAVAILABLE ? (
        // Null, or the words the conversion slot gets when a counter is down: the same muted style as the Clicks tile beside it.
        <p className="mt-3 text-xs leading-7 text-[#64717a]" data-measure={measure} data-unavailable="true">
          {MEASURE_UNAVAILABLE}
        </p>
      ) : typeof value === "string" && !/\d/.test(value) ? (
        // A sentence ("Not enough clicks yet") reads as a sentence, not as a numeral; it wraps cleanly at 390 px.
        <p className="mt-3 text-sm font-medium leading-7 text-[#20282c]" data-measure={measure} data-sentence="true">
          {value}
        </p>
      ) : (
        <p className="mt-3 font-mono text-[28px] font-medium leading-7 tabular-nums text-[#20282c]" data-measure={measure}>
          {typeof value === "number" ? formatCount(value) : value}
        </p>
      )}
    </div>
  );
}
