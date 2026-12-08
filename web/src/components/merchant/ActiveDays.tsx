"use client";

import { back, dayMonth, weekdayDayMonth, withUnit } from "@/lib/format";
import { daysTarget } from "@/lib/merchant";
import { useDays, useFeatures } from "@/lib/useAgent";
import s from "./Merchant.module.css";
import { Loading, Panel, RegionError } from "./Region";

const WEEK = ["M", "T", "W", "T", "F", "S", "S"];
const DAY = 86_400;

/**
 * The last 30 UTC days as a week calendar, Monday first. A day with a sale of at least 0.01 tUSD8 is filled
 * in the ink of the tier the shop reaches (plain ink before it reaches one; never lime); a day without is dashed;
 * days after today complete the last row.
 */
export function ActiveDays({ merchant, index }: { merchant: string; index: string }) {
  const q = useDays(merchant);
  const f = useFeatures(merchant);

  let body;
  let right: string | undefined;
  if (q.isPending) body = <Loading heights={[184]} />;
  else if (q.isError && !q.data) body = <RegionError error={q.error} onRetry={() => q.refetch()} />;
  else {
    const days = q.data!.days.slice(-30);
    const active = days.filter((d) => d.sales > 0).length;
    right = `${active} of 30`;
    const first = Date.parse(`${days[0]!.date}T00:00:00Z`) / 1000;
    const lead = (new Date(first * 1000).getUTCDay() + 6) % 7; // Monday = 0
    const trail = (7 - ((lead + days.length) % 7)) % 7;

    body = (
      <>
        <div className={`${s.week} ah-label`} aria-hidden="true">
          {WEEK.map((w, i) => (
            <span key={i}>{w}</span>
          ))}
        </div>
        <div className={s.grid} data-tier={f.data?.tier ?? undefined}>
          {Array.from({ length: lead }, (_, i) => (
            <span key={`lead${i}`} />
          ))}
          {days.map((d, i) => {
            const t = first + i * DAY;
            const today = i === days.length - 1;
            const col = (lead + i) % 7;
            const label = `${weekdayDayMonth(t)} · ${d.sales} ${d.sales === 1 ? "sale" : "sales"} · ${withUnit(back(BigInt(d.volume), "headline"))}`;
            return d.sales > 0 ? (
              <span key={d.date} className={`${s.day} ${s.dayActive} ${today ? s.dayToday : ""}`} tabIndex={0} aria-label={label}>
                {new Date(t * 1000).getUTCDate()}
                <span className={`${s.dayTip} ${col < 3 ? s.dayTipStart : s.dayTipEnd} ah-mono`} aria-hidden="true">
                  {label}
                </span>
              </span>
            ) : (
              <span key={d.date} className={`${s.day} ${s.dayIdle} ${today ? s.dayToday : ""}`} aria-label={`${weekdayDayMonth(t)} · no sales`}>
                {new Date(t * 1000).getUTCDate()}
              </span>
            );
          })}
          {Array.from({ length: trail }, (_, i) => (
            <span key={`trail${i}`} className={`${s.day} ${s.dayFuture}`} aria-hidden="true">
              {new Date((first + (days.length + i) * DAY) * 1000).getUTCDate()}
            </span>
          ))}
        </div>
        <div className={s.daysFoot}>
          <span className="ah-label">
            {dayMonth(first)} <span className="ah-glyph">→</span> today
          </span>
          {f.data && <span className="ah-label">{daysTarget(f.data.tiers, f.data.features)}</span>}
        </div>
      </>
    );
  }

  return (
    <Panel index={index} title="Active days" right={right}>
      {body}
    </Panel>
  );
}
