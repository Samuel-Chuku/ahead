"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AdvanceTicket } from "@/components/ahead/AdvanceTicket";
import { Chip } from "@/components/ahead/Chip";
import { TxRef } from "@/components/ahead/TxRef";
import { back, clock, shortOrder } from "@/lib/format";
import { frameAt, type ReplayPlan } from "@/lib/landing";
import type { TicketModel } from "@/lib/ticket";
import s from "./Landing.module.css";

/** How long each beat holds, in ms. The sales share about 12 seconds, whatever their number. */
const OFFER_MS = 2800;
const ACCEPT_MS = 1400;
const SALES_TOTAL_MS = 12_000;
const STEP_MIN_MS = 260;
const STEP_MAX_MS = 900;

type Phase = { at: "offer" } | { at: "accepting" } | { at: "sales"; n: number };

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * The hero: the Ahead loop played on the real Advance Ticket. The offer arrives, is accepted, then the sales come
 * in one at a time and each one's holdback fills the meter. Visitors can press Accept themselves, or Replay.
 * Under reduced motion it shows the final ticket at once.
 */
export function HeroReplay({ plan, merchantName }: { plan: ReplayPlan; merchantName: string }) {
  const [phase, setPhase] = useState<Phase>({ at: "offer" });
  const [visible, setVisible] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const steps = plan.steps.length;
  const stepMs = Math.min(STEP_MAX_MS, Math.max(STEP_MIN_MS, Math.floor(SALES_TOTAL_MS / Math.max(1, steps))));

  // Start when the ticket is on screen, so the first beat isn't missed below the fold on small screens.
  useEffect(() => {
    if (reducedMotion()) {
      setPhase({ at: "sales", n: steps });
      return;
    }
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && setVisible(true), { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, [steps]);

  useEffect(() => {
    if (!visible) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    if (phase.at === "offer") t = setTimeout(() => setPhase({ at: "accepting" }), OFFER_MS);
    else if (phase.at === "accepting") t = setTimeout(() => setPhase({ at: "sales", n: 0 }), ACCEPT_MS);
    else if (phase.n < steps) t = setTimeout(() => setPhase({ at: "sales", n: phase.n + 1 }), stepMs);
    return () => clearTimeout(t);
  }, [phase, visible, steps, stepMs]);

  const replay = useCallback(() => {
    setPhase(reducedMotion() ? { at: "sales", n: steps } : { at: "offer" });
    setVisible(true);
  }, [steps]);
  const accept = useCallback(() => setPhase({ at: "accepting" }), []);

  const model: TicketModel =
    phase.at === "offer" ? plan.base : phase.at === "accepting" ? { ...plan.base, state: "accepting" } : frameAt(plan, phase.n);
  const played = phase.at === "sales" ? Math.min(phase.n, steps) : 0;
  const done = phase.at === "sales" && played >= steps;
  // The ticket's clock is the replay's: the time of the latest sale played, so pace and projection read true.
  const now = played > 0 ? plan.steps[played - 1]!.blockTime : (plan.final.acceptedAt ?? 0);
  const recent = plan.steps.slice(Math.max(0, played - 3), played).reverse();

  const status =
    phase.at === "offer"
      ? "The agent's offer, signed. Nothing has moved yet."
      : phase.at === "accepting"
        ? "One signature. The principal goes to the shop."
        : done
          ? plan.final.state === "repaid"
            ? "Repaid. The shop keeps 100% of every sale from here."
            : "Every sale so far has paid its share. The rest follows the next sales."
          : "Each sale splits at checkout. The holdback comes back to the pool.";

  return (
    <div ref={root} className={s.replay}>
      <div className={s.replayHead}>
        <span className="ah-label">
          {plan.kind === "real" ? "Replay · real advance" : "Replay · worked example"} · {merchantName}
        </span>
        <span className="ah-label">
          {plan.kind === "real" ? "Repayment" : "Sale"} {played} of {steps}
        </span>
      </div>

      <AdvanceTicket model={model} now={now} onAccept={phase.at === "offer" ? accept : undefined} />

      <div className={s.replayFoot}>
        <p className={s.replayStatus} aria-live="polite">
          {status}
        </p>
        <button type="button" className={s.textAction} onClick={replay}>
          Replay
        </button>
      </div>

      <ol className={s.mini} aria-label="Latest sales in the replay">
        {recent.length === 0 ? (
          <li className={s.miniEmpty}>Sales appear here as they repay.</li>
        ) : (
          recent.map((r) => (
            <li key={`${r.txHash}${r.orderId}`} className={s.miniRow}>
              <span className={`${s.miniTime} ah-mono`}>{clock(r.blockTime)}</span>
              <span className={s.miniDesc}>{r.orderId ? `Sale · order ${shortOrder(r.orderId)}` : "Paid early by the shop"}</span>
              <Chip variant="repaid">+{back(r.amount, "ledger")} back</Chip>
              <TxRef hash={r.txHash} compact />
            </li>
          ))
        )}
      </ol>

      <p className={s.replayNote}>
        {plan.kind === "real"
          ? "This advance and every repayment are real transactions on Aevum testnet. Each lime cell links to the transaction that filled it."
          : `Every sale here is a real ${merchantName} sale on Aevum testnet, linked to its transaction. The advance is the one the agent's policy sizes from that history today; none is open yet, so the holdback shows what each sale would repay.`}
      </p>
    </div>
  );
}
