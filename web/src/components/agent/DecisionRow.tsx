"use client";

import Link from "next/link";
import { useId } from "react";
import { DeclinedChip, TierChip } from "@/components/ahead/Chip";
import { ChevronGlyph } from "@/components/ahead/glyphs";
import type { Decision } from "@/lib/agent";
import { back, bpsPercent, clock, dayMonth, shortAddress, withUnit } from "@/lib/format";
import { declineShort } from "@/lib/merchant";
import { useShopName } from "@/lib/useAgent";
import s from "./DecisionRow.module.css";

/** A decision's own page. */
export const decisionHref = (id: number) => `/agent/${id}`;

/** The decision in one line: the terms an offer carried, or a decline's main reason. */
export function decisionSummary(d: Decision): string {
  if (d.decision === "offer") {
    if (!d.terms) return `Offer at tier ${d.tier}`;
    const terms = `${withUnit(back(BigInt(d.terms.principal), "headline"))} · ${bpsPercent(d.terms.feeBps)} fee · ${bpsPercent(d.terms.holdbackBps)} of sales`;
    return d.acceptTxHash ? `${terms} · accepted` : terms;
  }
  const reason = declineShort(d.reasons[0] ?? "");
  const more = d.reasons.length > 1 ? ` (+${d.reasons.length - 1} more)` : "";
  return `${reason[0]!.toUpperCase()}${reason.slice(1)}${more}`;
}

/**
 * One decision as a slim strip: its ink on the left edge, the stamp, the shop and time, the one-line summary. It
 * opens in place to the agent's explanation and the numbers it read, with a link to the decision's own page.
 * `hideShop` drops the shop name where the page is already that shop's.
 */
export function DecisionRow({ d, open, onToggle, hideShop }: { d: Decision; open: boolean; onToggle: () => void; hideShop?: boolean }) {
  const name = useShopName(d.merchant);
  const bodyId = useId();
  const offer = d.decision === "offer";
  const f = d.features;

  return (
    <li className={s.row} data-decision={d.decision} data-tier={offer ? d.tier : undefined} data-open={open || undefined}>
      <button type="button" className={s.bar} aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
        <span className={s.stamp}>{offer ? <TierChip tier={d.tier ?? ""}>Offer · {d.tier}</TierChip> : <DeclinedChip />}</span>
        <span className={s.main}>
          {!hideShop && <span className={s.shop}>{name ?? shortAddress(d.merchant)}</span>}
          <span className={s.summary}>{decisionSummary(d)}</span>
        </span>
        <span className={s.when}>
          {dayMonth(d.createdAt)} · {clock(d.createdAt).slice(0, 5)}
        </span>
        <span className={s.chevron} aria-hidden="true">
          <ChevronGlyph />
        </span>
      </button>
      {open && (
        <div id={bodyId} className={s.body}>
          {d.rationale && <p className={s.rationale}>{d.rationale}</p>}
          <p className={s.figures}>
            {f.count30} sales · {f.activeDays30} active days · {f.payers30} buyers · {bpsPercent(f.washShareBps)} wash ·{" "}
            {withUnit(back(BigInt(f.volume30), "headline"))} in 30 days
          </p>
          <Link className={s.open} href={decisionHref(d.id)}>
            Open decision #{d.id} <span className="ah-glyph">→</span>
          </Link>
        </div>
      )}
    </li>
  );
}
