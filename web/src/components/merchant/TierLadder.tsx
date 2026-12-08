"use client";

import { blockNumber } from "@/lib/format";
import { ladder, nextStep, rungTerms } from "@/lib/merchant";
import { useFeatures } from "@/lib/useAgent";
import s from "./Merchant.module.css";
import { Loading, Panel, RegionError } from "./Region";

/**
 * The tier ladder: A at the top, each rung tinted in its tier's ink. The rung the merchant reaches is filled
 * solid in that ink with the `YOU` tag. No lime: reaching a tier isn't money coming back.
 */
export function TierLadder({ merchant, index }: { merchant: string; index: string }) {
  const q = useFeatures(merchant);
  const right = q.data ? `As of block ${blockNumber(q.data.asOfBlock)}` : undefined;

  let body;
  if (q.isPending) body = <Loading heights={[64, 64, 64]} />;
  else if (q.isError && !q.data) body = <RegionError error={q.error} onRetry={() => q.refetch()} />;
  else {
    const { features: f, tier, tiers } = q.data!;
    const rungs = ladder(tiers, f, tier);
    const note = nextStep(tiers, f, tier);
    body = (
      <>
        <p className={s.ladderHave}>
          This shop: <strong>{f.count30}</strong> {f.count30 === 1 ? "sale" : "sales"} on <strong>{f.activeDays30}</strong>{" "}
          {f.activeDays30 === 1 ? "day" : "days"} in the last 30
        </p>
        <div className={s.rungs}>
          {rungs.map((r) => {
            const line = (met: boolean, need: number, unit: string) => {
              const text = `${need}+ ${unit}`;
              return (
                <span className={`${s.req} ${met ? "" : s.reqUnmet}`}>
                  <span className={met ? "ah-glyph" : undefined}>{met ? "✓" : "·"}</span> {text}
                </span>
              );
            };
            return (
              <div key={r.tier} data-tier={r.tier} className={`${s.rung} ${r.reached ? s.rungYou : ""}`}>
                <span className={`${s.letter} ah-display`}>{r.tier}</span>
                <span className={s.reqs}>
                  {line(r.salesMet, r.row.minSales, "sales")}
                  {line(r.daysMet, r.row.minDays, "days")}
                </span>
                <span className={s.rungTerms}>
                  {r.reached && <span className={s.youTag}>You</span>}
                  {rungTerms(r.row)}
                </span>
              </div>
            );
          })}
        </div>
        {!tier && note && <p className={s.ladderNote}>{note[0]!.toUpperCase() + note.slice(1)}.</p>}
      </>
    );
  }

  return (
    <Panel index={index} title="Tier" right={right}>
      {body}
    </Panel>
  );
}
