"use client";

import { Chip } from "@/components/ahead/Chip";
import { TxRef } from "@/components/ahead/TxRef";
import type { Advance, Sale } from "@/lib/agent";
import { back, clock, shortOrder, weekdayDayMonth } from "@/lib/format";
import { useAdvance, useSales } from "@/lib/useAgent";
import s from "./Merchant.module.css";
import { Empty, Loading, Panel, RegionError } from "./Region";

interface Row {
  key: string;
  time: number;
  block: number;
  logIndex: number;
  desc: string;
  amount: bigint;
  /** A sale's holdback (lime only when > 0), or the advance going out. */
  back: { kind: "holdback"; amount: bigint } | { kind: "out" } | null;
  txHash: string;
}

const fromSale = (x: Sale): Row => ({
  key: `${x.txHash}:${x.logIndex}`,
  time: x.blockTime,
  block: x.blockNumber,
  logIndex: x.logIndex,
  desc: `Sale · order ${shortOrder(x.orderId)}`,
  amount: BigInt(x.amount),
  back: BigInt(x.holdback) > 0n ? { kind: "holdback", amount: BigInt(x.holdback) } : null,
  txHash: x.txHash,
});

const fromAdvance = (a: Advance): Row => ({
  key: `adv:${a.accepted.txHash}`,
  time: a.accepted.blockTime,
  block: a.accepted.blockNumber,
  logIndex: a.accepted.logIndex,
  desc: `Advance #${a.advanceId} accepted`,
  amount: BigInt(a.principal),
  back: { kind: "out" },
  txHash: a.accepted.txHash,
});

const day = (t: number) => Math.floor(t / 86_400);

/**
 * The merchant's ledger: every sale, newest first, with a date row above each UTC day. A sale with holdback
 * carries the lime `+0.0080 BACK` chip: money that came back through that sale, linked to its transaction.
 */
export function LedgerPanel({ merchant, index }: { merchant: string; index: string }) {
  const sales = useSales(merchant);
  const adv = useAdvance(merchant);

  let body;
  if (sales.isPending) body = <Loading heights={[48, 48, 48]} />;
  else if (sales.isError && !sales.data) body = <RegionError error={sales.error} onRetry={() => sales.refetch()} />;
  else {
    const rows = sales.data!.sales.map(fromSale);
    const a = adv.data?.advance;
    // The advance going out sits in the ledger in block order, if it falls within the page of sales shown.
    const oldest = rows[rows.length - 1];
    if (a && (!oldest || a.accepted.blockNumber >= oldest.block || !sales.data!.next)) rows.push(fromAdvance(a));
    rows.sort((x, y) => y.block - x.block || y.logIndex - x.logIndex);

    body =
      rows.length === 0 ? (
        <Empty>No sales yet. Every sale through the Ahead checkout builds the history an offer is sized from.</Empty>
      ) : (
        <div className={s.rows}>
          {rows.map((r, i) => (
            <div key={r.key}>
              {(i === 0 || day(rows[i - 1]!.time) !== day(r.time)) && <div className={`${s.dateRow} ah-label`}>{weekdayDayMonth(r.time)}</div>}
              <div className={s.row}>
                <span className={s.time}>{clock(r.time)}</span>
                <span className={s.desc}>
                  {r.desc}
                  <span className={s.mobileRef}>
                    <TxRef hash={r.txHash} compact />
                  </span>
                </span>
                <span className={s.amount}>{back(r.amount, "ledger")}</span>
                <span className={s.back}>
                  {r.back?.kind === "holdback" ? (
                    <Chip variant="repaid">+{back(r.back.amount, "ledger")} back</Chip>
                  ) : r.back?.kind === "out" ? (
                    <span className="ah-label">Out</span>
                  ) : null}
                </span>
                <span className={s.link}>
                  <TxRef hash={r.txHash} compact />
                </span>
              </div>
            </div>
          ))}
          {sales.data!.next && <p className={`${s.more} ah-label`}>Showing the latest {sales.data!.sales.length} sales</p>}
        </div>
      );
  }

  return (
    <Panel index={index} title="Ledger" right={<>Amounts in <span className="ah-case">tUSD8</span></>}>
      {body}
    </Panel>
  );
}
