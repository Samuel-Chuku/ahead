"use client";

import Link from "next/link";
import { Chip, DeclinedChip, TierChip } from "@/components/ahead/Chip";
import { TxRef } from "@/components/ahead/TxRef";
import type { Decision } from "@/lib/agent";
import { back, bpsPercent, clock, shortAddress, weekdayDayMonth, withUnit } from "@/lib/format";
import { declineCopy, MAX_WASH_BPS, merchantName } from "@/lib/merchant";
import s from "./Agent.module.css";

/** The card's anchor on /agent, so a merchant page can link straight to the decision it just got. */
export const decisionAnchor = (id: number) => `decision-${id}`;

/**
 * One underwriting decision, as a log entry: who, when, the agent's own words, the features it decided on,
 * and either the terms (with the acceptance once it's on chain) or the decline in plain words. No actions.
 */
export function DecisionCard({ d, highlight }: { d: Decision; highlight?: boolean }) {
  const name = merchantName(d.merchant);
  const f = d.features;
  const offer = d.decision === "offer";
  const wash = f.washShareBps > MAX_WASH_BPS;

  return (
    <article
      id={decisionAnchor(d.id)}
      className={`${s.card} ${highlight ? s.cardTarget : ""}`}
      data-decision={d.decision}
      data-tier={offer ? d.tier : undefined}
      aria-label={`${offer ? "Offer" : "Decline"} for ${name ?? d.merchant}`}
    >
      <header className={s.cardHead}>
        <div className={s.who}>
          <span className={s.whoLine}>
            {name && (
              <Link className={s.name} href={`/merchants/${d.merchant}`}>
                {name}
              </Link>
            )}
            {name ? (
              <span className={s.addr}>{shortAddress(d.merchant)}</span>
            ) : (
              <Link className={`${s.addr} ${s.name}`} href={`/merchants/${d.merchant}`}>
                {shortAddress(d.merchant)}
              </Link>
            )}
          </span>
          <span className={s.time}>
            {weekdayDayMonth(d.createdAt)} · {clock(d.createdAt)}
          </span>
        </div>
        {offer ? <TierChip tier={d.tier ?? ""}>Offer · tier {d.tier}</TierChip> : <DeclinedChip />}
      </header>

      {d.rationale && (
        <p className={s.rationale}>
          {d.rationale}
          {d.rationaleSource === "template" && <span className={`ah-label ${s.template}`}>Template</span>}
        </p>
      )}

      <dl className={s.features}>
        <Feature label="30d volume" value={withUnit(back(BigInt(f.volume30), "headline"))} />
        <Feature label="Sales" value={String(f.count30)} />
        <Feature label="Active days" value={String(f.activeDays30)} />
        <Feature label="Payers" value={String(f.payers30)} />
        <Feature label="Top payer" value={bpsPercent(f.topPayerShareBps)} />
        <Feature label="Wash share" value={bpsPercent(f.washShareBps)} flag={wash ? "Over 30%" : undefined} />
      </dl>

      {offer && d.terms ? (
        <div className={s.terms}>
          <span>
            {withUnit(back(BigInt(d.terms.principal), "headline"))} · fee {bpsPercent(d.terms.feeBps)} · holdback {bpsPercent(d.terms.holdbackBps)} ·{" "}
            {d.terms.termDays} d
          </span>
          {d.acceptTxHash && (
            <TxRef hash={d.acceptTxHash}>
              <Chip>Accepted</Chip>
            </TxRef>
          )}
        </div>
      ) : (
        !offer && (
          <div className={s.decline}>
            <span className={s.strip} aria-hidden="true" />
            <p className={s.declineText}>{declineCopy(d.reasons[0] ?? "", f)}</p>
          </div>
        )
      )}
    </article>
  );
}

function Feature({ label, value, flag }: { label: string; value: string; flag?: string }) {
  return (
    <div className={s.feature}>
      <dt className="ah-label">{label}</dt>
      <dd className={s.featureValue}>
        {value}
        {flag && <DeclinedChip>{flag}</DeclinedChip>}
      </dd>
    </div>
  );
}
