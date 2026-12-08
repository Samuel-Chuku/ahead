"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { DeclinedChip, TierChip } from "@/components/ahead/Chip";
import type { OfferResult } from "@/lib/agent";
import { back, bpsPercent, withUnit } from "@/lib/format";
import { declineShort } from "@/lib/merchant";
import { decisionAnchor } from "./DecisionCard";
import s from "./DecisionStrip.module.css";

/** What the agent does between receiving a request and answering, in the order it does it. */
const STEPS = [
  "Reading 30 days of sales on Aevum",
  "Checking who funded the buyers",
  "Scoring against the tiers",
  "Writing its reasons",
];

/**
 * Shown while the agent decides: a dither swatch (the pending texture) and the step it is on. The steps advance
 * every 1.2 s and stop on the last; under reduced motion the swatch holds still.
 */
export function DecidingStrip() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStep((n) => Math.min(n + 1, STEPS.length - 1)), 1200);
    return () => clearInterval(id);
  }, []);
  return (
    <div className={s.strip} data-state="deciding" role="status" aria-live="polite">
      <span className={s.swatch} aria-hidden="true" />
      <span className={s.what}>
        <span className="ah-label">The agent is deciding</span>
        <span className={s.step}>{STEPS[step]}…</span>
      </span>
      <span className={`ah-label ${s.right}`}>
        {step + 1} / {STEPS.length}
      </span>
    </div>
  );
}

/**
 * The agent's answer, the moment it lands: offer (in the tier's ink) or decline (in the decline ink), the
 * headline terms or the main reason, and a link to the full decision on /agent.
 */
export function DecisionResultStrip({ result }: { result: OfferResult }) {
  const offer = result.decision === "offer";
  return (
    <div className={s.strip} data-state={result.decision} data-tier={offer ? result.tier : undefined} role="status" aria-live="polite">
      <span className={s.swatch} aria-hidden="true" />
      <span className={s.what}>
        <span className={s.stamp}>
          <span className="ah-label">The agent decided</span>
          {offer ? <TierChip tier={result.tier ?? ""}>Offer · tier {result.tier}</TierChip> : <DeclinedChip />}
        </span>
        <span className={s.step}>
          {offer && result.terms
            ? `${withUnit(back(BigInt(result.terms.principal), "headline"))} at a ${bpsPercent(result.terms.feeBps)} fee, ${bpsPercent(result.terms.holdbackBps)} of each sale until repaid`
            : `Main reason: ${declineShort(result.reasons[0] ?? "")}`}
        </span>
      </span>
      <Link className={s.link} href={`/agent#${decisionAnchor(result.decisionId)}`}>
        See the decision <span className="ah-glyph">→</span>
      </Link>
    </div>
  );
}
