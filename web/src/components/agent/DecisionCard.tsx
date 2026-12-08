"use client";

import Link from "next/link";
import { Chip, DeclinedChip, TierChip } from "@/components/ahead/Chip";
import { TxRef } from "@/components/ahead/TxRef";
import type { Decision } from "@/lib/agent";
import { back, blockNumber, bpsPercent, clock, shortAddress, weekdayDayMonth, withUnit } from "@/lib/format";
import { ExternalGlyph } from "@/components/ahead/glyphs";
import { declineCopy, MAX_WASH_BPS } from "@/lib/merchant";
import { useShopName } from "@/lib/useAgent";
import { useNetwork } from "@/lib/network";
import { blockUrl } from "@/lib/tx";
import s from "./Agent.module.css";

/** The card's anchor on /agent, so a merchant page can link straight to the decision it just got. */
export const decisionAnchor = (id: number) => `decision-${id}`;

/**
 * One underwriting decision, as a log entry: who, when, the agent's own words, the features it decided on,
 * and either the terms (with the acceptance once it's on chain) or the decline in plain words. No actions.
 */
export function DecisionCard({ d, highlight }: { d: Decision; highlight?: boolean }) {
  const name = useShopName(d.merchant);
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

      {/* The outcome, in the decision's ink: why it was declined, or what became of the offer. */}
      <div className={s.decline}>
        <span className={s.strip} aria-hidden="true" />
        <p className={s.declineText}>
          {offer
            ? d.terms
              ? `Offered ${withUnit(back(BigInt(d.terms.principal), "headline"))} at tier ${d.tier}. ${
                  d.acceptTxHash
                    ? "The shop accepted it in one transaction, and every sale since repays it."
                    : "Signed for one hour; the shop decides whether to accept it."
                }`
              : `Offered at tier ${d.tier}.`
            : declineCopy(d.reasons[0] ?? "", f)}
        </p>
      </div>

      {/* Every card ends the same way: the terms (or that there are none), where the agent read the chain, and
          for an accepted offer its acceptance. A decline never goes on chain, so its proof is the block it read. */}
      <footer className={s.terms}>
        <span>
          {offer && d.terms
            ? `${withUnit(back(BigInt(d.terms.principal), "headline"))} · fee ${bpsPercent(d.terms.feeBps)} · holdback ${bpsPercent(d.terms.holdbackBps)} · ${d.terms.termDays} d`
            : "No terms · nothing goes on chain"}
        </span>
        <span className={s.proof}>
          <BlockRef block={d.asOfBlock} />
          {d.acceptTxHash && (
            <TxRef hash={d.acceptTxHash}>
              <Chip>Accepted</Chip>
            </TxRef>
          )}
        </span>
      </footer>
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

/** The block the agent read the shop's sales at, linked on the explorer where there is one. */
function BlockRef({ block }: { block: number }) {
  const { net } = useNetwork();
  const url = blockUrl(net.chain.id, block);
  const text = `Read at block ${blockNumber(block)}`;
  return url ? (
    <a className={s.blockLink} href={url} target="_blank" rel="noreferrer" title="The chain as the agent read it for this decision">
      {text} <ExternalGlyph />
      <span className="ah-sr">(opens in a new tab)</span>
    </a>
  ) : (
    <span className={s.blockLink}>{text}</span>
  );
}
