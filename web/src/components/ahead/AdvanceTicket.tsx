"use client";

import { useEffect, useRef, useState } from "react";
import {
  back, blockNumber, bpsPercent, clock, countdown, dayMonth, owed as owedFmt, percent, shortAddress, shortOrder, withUnit,
} from "@/lib/format";
import { closedLabel, filledCells, paceLabel, projection, type TicketModel, type TicketState } from "@/lib/ticket";
import { Button } from "./Button";
import { Chip, type ChipVariant } from "./Chip";
import { CopyGlyph, ExternalGlyph } from "./glyphs";
import { OfferBarcode } from "./OfferBarcode";
import { RepaymentMeter, type MeterMode } from "./RepaymentMeter";
import s from "./Ticket.module.css";

interface Props {
  model: TicketModel;
  /** Explorer link for a transaction, or null where there is no explorer. */
  txUrl: (hash: string) => string | null;
  /** Offers: accept it. The ticket shows the busy state while `model.state` is "accepting". */
  onAccept?: () => void;
  /** A sale this browser submitted, not yet in a block: its holdback shows as pending cells. */
  pendingHoldback?: bigint;
  /** Fixed clock (unix seconds) for previews and tests; otherwise the browser's, ticking. */
  now?: number;
}

const STAMP: Record<TicketState, [ChipVariant, string]> = {
  offer: ["owed", "Offered"],
  accepting: ["pending", "Accepting"],
  active: ["resting", "Active"],
  repaid: ["repaid", "Repaid"],
  behind: ["blocked", "Behind"],
  written_off: ["blocked", "Written off"],
};

const METER: Record<TicketState, MeterMode> = {
  offer: "owed",
  accepting: "owed",
  active: "active",
  repaid: "repaid",
  behind: "blocked",
  written_off: "blocked",
};

/** The browser clock in unix seconds, ticking every `everyMs`; null until mounted so server and client agree. */
function useNow(fixed: number | undefined, everyMs: number): number | null {
  const [now, setNow] = useState<number | null>(fixed ?? null);
  useEffect(() => {
    if (fixed !== undefined) return setNow(fixed);
    const tick = () => setNow(Math.floor(Date.now() / 1000));
    tick();
    const id = setInterval(tick, everyMs);
    return () => clearInterval(id);
  }, [fixed, everyMs]);
  return now;
}

/** One meter cell's fill time, from the --ah-step token (0 under reduced motion). */
function stepMs(): number {
  if (typeof window === "undefined") return 0;
  const v = getComputedStyle(document.documentElement).getPropertyValue("--ah-step").trim();
  const n = parseFloat(v);
  return Number.isFinite(n) ? (v.endsWith("s") && !v.endsWith("ms") ? n * 1000 : n) : 0;
}

/**
 * Live update: when new repayments arrive, the cells they cover turn repaid one at a time, each over --ah-step,
 * staggered by --ah-step, at most 10 animated per update (more switch at once). The figures in the header and
 * footnote change in the same frame as the last cell.
 */
function useSteppedFill(repaid: bigint, owed: bigint) {
  const target = filledCells(repaid, owed, 40);
  const [shown, setShown] = useState(target);
  const [settled, setSettled] = useState(repaid);
  const shownRef = useRef(target);

  useEffect(() => {
    const from = shownRef.current;
    const diff = target - from;
    const step = stepMs();
    const set = (n: number) => {
      shownRef.current = n;
      setShown(n);
    };
    if (diff <= 0 || diff > 10 || step === 0) {
      set(target);
      setSettled(repaid);
      return;
    }
    const timers = Array.from({ length: diff }, (_, i) =>
      setTimeout(() => {
        set(from + i + 1);
        if (i === diff - 1) setSettled(repaid);
      }, i * step),
    );
    return () => timers.forEach(clearTimeout);
  }, [target, repaid]);

  return { shown, settled };
}

function CopyAddress({ address }: { address: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1600);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <button
      type="button"
      className={s.copy}
      aria-label={done ? "Address copied" : "Copy address"}
      onClick={() => navigator.clipboard?.writeText(address).then(() => setDone(true), () => {})}
    >
      {done ? <span className="ah-glyph" aria-hidden="true">✓</span> : <CopyGlyph />}
    </button>
  );
}

/**
 * The Advance Ticket: an advance from the pool to a merchant, cut by a perforation. Terms above it; the repayment
 * meter and the offer barcode below.
 */
export function AdvanceTicket({ model: m, txUrl, onAccept, pendingHoldback, now: fixedNow }: Props) {
  const isOffer = m.state === "offer" || m.state === "accepting";
  const now = useNow(fixedNow, isOffer ? 1000 : 60_000);
  const { shown, settled } = useSteppedFill(m.repaid, m.owed);
  const expired = isOffer && m.expiresAt !== undefined && now !== null && now >= m.expiresAt;
  const pendingCells = pendingHoldback ? filledCells(m.repaid + pendingHoldback, m.owed, 40) - filledCells(m.repaid, m.owed, 40) : 0;

  const [stampVariant, stampText] = expired ? (["blocked", "Expired"] as const) : STAMP[m.state];
  const ticketCls = [s.ticket, m.state === "offer" && !expired && s.owed, m.state === "accepting" && s.pending].filter(Boolean).join(" ");
  const latest = m.repayments[m.repayments.length - 1];

  return (
    <section className={ticketCls} aria-label={isOffer ? "Offer" : `Advance ${m.advanceId ?? ""}`.trim()}>
      <div className={s.stubTop}>
        <div className={s.route}>
          <div className={s.end}>
            <span className="ah-label">From · {m.acceptedAt !== undefined ? dayMonth(m.acceptedAt) : "on accept"}</span>
            <span className={s.pool}>Ahead pool</span>
          </div>
          <div className={s.leg} aria-hidden="true">
            <hr />
            <span className={s.legText}>
              {m.termDays} days <span className="ah-glyph">→</span>
            </span>
            <hr />
          </div>
          <div className={`${s.end} ${s.endRight}`}>
            <span className="ah-label">To · due {m.dueAt !== undefined ? dayMonth(m.dueAt) : `${m.termDays} days later`}</span>
            <span className={s.who}>
              <span>{shortAddress(m.merchant)}</span>
              <CopyAddress address={m.merchant} />
            </span>
          </div>
        </div>

        <div className={s.principalRow}>
          <div className={s.principal}>
            <span className="ah-label">{isOffer ? "Offered" : "Principal"}</span>
            <span className={`${s.principalValue} ah-display`}>
              {back(m.principal, "headline")}
              <span className={s.unit}>tUSD8</span>
            </span>
          </div>
          <dl className={s.terms}>
            <Term label="Fee" value={bpsPercent(m.feeBps)} />
            <Term label="Holdback" value={bpsPercent(m.holdbackBps)} />
            <Term label="Total owed" value={owedFmt(m.owed, "headline")} />
          </dl>
        </div>

        <div className={s.stamps}>
          <Chip variant={stampVariant}>{stampText}</Chip>
          {m.tier && <Chip>Tier {m.tier}</Chip>}
          <span className={`ah-label ${s.stampsRight}`}>
            {isOffer
              ? m.expiresAt !== undefined && now !== null && (expired ? `Expired at ${clock(m.expiresAt).slice(0, 5)}` : `Expires in ${countdown(m.expiresAt - now)}`)
              : m.openedBlock !== undefined && `Opened block ${blockNumber(m.openedBlock)}`}
          </span>
        </div>
      </div>

      <div className={s.perf} aria-hidden="true">
        <i />
      </div>

      <div className={s.stubBottom}>
        <div className={s.meterHead}>
          <div>
            <span className="ah-label">Repaid through sales</span>
            <div>
              <span className={`${s.big} ah-display`}>{back(settled, "headline")}</span>
              <span className={s.of}>of {withUnit(owedFmt(m.owed, "headline"))}</span>
            </div>
          </div>
          <div className={s.headRight}>
            <span className={`${s.big} ah-display`}>{percent(settled, m.owed)}</span>
            <span className="ah-label">{isOffer ? "Starts when accepted" : now !== null ? paceLabel({ ...m, repaid: settled }, now) : ""}</span>
          </div>
        </div>

        <RepaymentMeter
          owed={m.owed}
          repaid={settled}
          shownCells={shown}
          repayments={m.repayments}
          mode={METER[m.state]}
          pendingCells={pendingCells}
          txUrl={txUrl}
        />

        {isOffer ? (
          <div className={s.action}>
            <Button glyph="→" busy={m.state === "accepting"} disabled={expired || !onAccept} onClick={onAccept}>
              {m.state === "accepting" ? "Accepting… waiting for block" : `Accept ${withUnit(back(m.principal, "headline"))}`}
            </Button>
          </div>
        ) : (
          <div className={s.foot}>
            {m.state === "repaid" && m.closed ? (
              <>
                <ClosedAt closed={m.closed} url={txUrl(m.closed.txHash)} />
                <span className={s.footRight}>{closedLabel(m)}</span>
              </>
            ) : (
              <>
                <span>
                  {latest && settled > 0n
                    ? `▲ Latest +${back(latest.amount, "ledger")}${latest.orderId ? ` · order ${shortOrder(latest.orderId)}` : ""} · ${clock(latest.blockTime)}`
                    : "No repayments yet. Each sale through the checkout repays part of this advance."}
                </span>
                <span className={s.footRight}>
                  {m.state === "active" ? (now !== null ? projection(m, now) : "") : "Holdback still applies to every sale"}
                </span>
              </>
            )}
          </div>
        )}

        <OfferBarcode
          hash={m.offerHash}
          caption={isOffer ? "Offer" : `Advance #${m.advanceId}`}
          href={!isOffer && m.acceptTxHash ? txUrl(m.acceptTxHash) : null}
        />
      </div>
    </section>
  );
}

function Term({ label, value }: { label: string; value: string }) {
  return (
    <div className={s.term}>
      <dt className="ah-label">{label}</dt>
      <dd className={s.termValue}>{value}</dd>
    </div>
  );
}

function ClosedAt({ closed, url }: { closed: { blockNumber: number }; url: string | null }) {
  const text = `Closed at block ${blockNumber(closed.blockNumber)}`;
  return url ? (
    <a className={s.footLink} href={url} target="_blank" rel="noreferrer">
      {text} <ExternalGlyph />
    </a>
  ) : (
    <span>{text}</span>
  );
}
