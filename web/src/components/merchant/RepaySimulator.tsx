"use client";

import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ahead/Button";
import { TierChip } from "@/components/ahead/Chip";
import type { TierName, TierRow } from "@/lib/agent";
import { back, bpsPercent, owed as owedFmt, withUnit } from "@/lib/format";
import { DAILY_RANGE, dailyAverage, DEFAULT_TIERS, estimatedAdvance, PRINCIPAL_RANGE, simulate, snap } from "@/lib/simulate";
import { useFeatures } from "@/lib/useAgent";
import s from "./Simulator.module.css";
import { Panel } from "./Region";

const DEFAULT_PRINCIPAL = 310_000n;
const DEFAULT_DAILY = 500_000n;

/**
 * "If you took an advance": three controls (the advance, the tier, sales a day) and the answer, worked out in
 * the browser with the agent's own tier table and the pool's pace rule. Starts from the shop's real numbers
 * when it has any. Nothing is signed or sent; the figures are a projection, so nothing here is lime.
 */
export function RepaySimulator({ merchant, index }: { merchant?: string; index?: string }) {
  const f = useFeatures(merchant ?? null);
  const tiers: TierRow[] = f.data?.tiers ?? DEFAULT_TIERS;

  const [tier, setTier] = useState<TierName>("B");
  const [principal, setPrincipal] = useState(DEFAULT_PRINCIPAL);
  const [daily, setDaily] = useState(DEFAULT_DAILY);
  const [seeded, setSeeded] = useState(false);

  // Once, when the shop's numbers arrive: its tier, its average day, and roughly what the agent would offer.
  useEffect(() => {
    if (seeded || !f.data) return;
    const shopTier = f.data.tier ?? "B";
    const organic = BigInt(f.data.features.organic30 ?? f.data.features.volume30);
    const avg = dailyAverage(organic, f.data.features.activeDays30);
    setTier(shopTier);
    if (avg) setDaily(snap(avg, DAILY_RANGE));
    const est = estimatedAdvance(organic, shopTier);
    if (est > 0n) setPrincipal(snap(est, PRINCIPAL_RANGE));
    setSeeded(true);
  }, [f.data, seeded]);

  const row = tiers.find((t) => t.tier === tier) ?? DEFAULT_TIERS[1];
  const r = simulate(principal, row, daily);
  const cells = Math.min(row.termDays, 60);
  const filled = Number.isFinite(r.days) ? Math.min(r.days, cells) : 0;

  const pace = r.behind
    ? `Behind pace: under half of what the term expects each day, so after 7 days anyone could flag it. Offer sizes keep this rare.`
    : r.withinTerm
      ? `On pace: repaid ${row.termDays - r.days === 0 ? "on the last day" : `${row.termDays - r.days} ${row.termDays - r.days === 1 ? "day" : "days"} before`} the ${row.termDays}-day term.`
      : `Past the ${row.termDays}-day term, but on pace: the holdback keeps running until it is repaid, with no late fee.`;

  return (
    <Panel index={index} title="Try an advance" right="Simulation">
      <div className={s.sim}>
        <Slider
          label="Advance"
          value={principal}
          range={PRINCIPAL_RANGE}
          onChange={setPrincipal}
          shown={withUnit(back(principal, "headline"))}
        />
        <div className={s.field}>
          <span className="ah-label">Tier</span>
          <div className={s.segment} role="group" aria-label="Tier">
            {tiers.map((t) => (
              <Button key={t.tier} size="small" kind={tier === t.tier ? "ticket" : "outline"} aria-pressed={tier === t.tier} onClick={() => setTier(t.tier)}>
                {`Tier ${t.tier}`}
              </Button>
            ))}
          </div>
          <span className={s.terms}>
            {bpsPercent(row.feeBps)} fee · {bpsPercent(row.holdbackBps)} of each sale · {row.termDays}-day term
          </span>
        </div>
        <Slider label="Your sales a day" value={daily} range={DAILY_RANGE} onChange={setDaily} shown={withUnit(back(daily, "headline"))} />

        <div className={s.answer} data-tier={tier} data-behind={r.behind || undefined}>
          <div className={s.answerHead}>
            <span>
              <span className="ah-label">Repaid in</span>
              <span>
                <span className={`${s.big} ah-display`}>{Number.isFinite(r.days) ? r.days : "·"}</span>
                <span className={s.bigUnit}>{r.days === 1 ? "day" : "days"}</span>
              </span>
            </span>
            <TierChip tier={tier} />
          </div>

          {/* One cell a day of the term; filled up to the day it's repaid. Ink, not lime: it's a projection. */}
          <div className={s.days} aria-hidden="true">
            {Array.from({ length: cells }, (_, i) => (
              <i key={i} className={i < filled ? s.dayOn : undefined} />
            ))}
          </div>
          <div className={s.scale}>
            <span>Day 1</span>
            <span>Day {cells}, end of term</span>
          </div>

          <dl className={s.figures}>
            <Figure label="Total owed" value={owedFmt(r.owed, "ledger")} />
            <Figure label="Fee" value={back(r.fee, "ledger")} />
            <Figure label="Back a day" value={back(r.perDay, "ledger")} />
          </dl>

          <p className={s.note}>{pace}</p>
          <p className={s.note}>
            A slow week only slows it down: if sales halve, so does the holdback, and it&apos;s repaid in{" "}
            <strong>{Number.isFinite(r.daysAtHalf) ? `${r.daysAtHalf} days` : "longer"}</strong>. Nothing falls due on a fixed date.
          </p>
        </div>
      </div>
    </Panel>
  );
}

function Slider({
  label,
  value,
  range,
  onChange,
  shown,
}: {
  label: string;
  value: bigint;
  range: { min: bigint; max: bigint; step: bigint };
  onChange: (v: bigint) => void;
  shown: string;
}) {
  const id = useId();
  const pct = Number(((value - range.min) * 100n) / (range.max - range.min));
  return (
    <div className={s.field}>
      <div className={s.fieldHead}>
        <label className="ah-label" htmlFor={id}>
          {label}
        </label>
        <output className={s.value} htmlFor={id}>
          {shown}
        </output>
      </div>
      <input
        id={id}
        className={s.range}
        type="range"
        min={Number(range.min)}
        max={Number(range.max)}
        step={Number(range.step)}
        value={Number(value)}
        style={{ "--fill": `${pct}%` } as React.CSSProperties}
        onChange={(e) => onChange(BigInt(e.target.value))}
      />
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="ah-label">{label}</dt>
      <dd className={s.figure}>{value}</dd>
    </div>
  );
}
