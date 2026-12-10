"use client";

import { useState } from "react";
import { Button } from "@/components/ahead/Button";
import { Chip } from "@/components/ahead/Chip";
import { ChevronGlyph } from "@/components/ahead/glyphs";
import { TxRef } from "@/components/ahead/TxRef";
import { SaleTree, saleTreeRow, type TreeRow } from "@/components/lend/SaleTree";
import l from "@/components/lend/Lend.module.css";
import type { Advance, Sale } from "@/lib/agent";
import { back, clock, exact, shortAddress, shortOrder, weekdayDayMonth, withUnit } from "@/lib/format";
import { splitRepayments } from "@/lib/repay";
import { useAdvance, useSales, useShopName } from "@/lib/useAgent";
import s from "./Merchant.module.css";
import { Empty, Loading, Panel, RegionError } from "./Region";

interface Row {
  key: string;
  time: number;
  block: number;
  logIndex: number;
  desc: string;
  amount: bigint;
  /** Money back to the pool (lime): a sale's holdback when > 0, or the shop paying early. Or the advance going out. */
  back: { kind: "holdback"; amount: bigint } | { kind: "out" } | { kind: "early"; amount: bigint } | null;
  txHash: string;
  /** For money back to the pool: the same tree the Lend page opens (sale → pool → principal and fee, rest to the shop; or an early payment → principal and fee). */
  tree: TreeRow | null;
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
  tree: saleTreeRow(x),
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
  tree: null,
});

/** The advance's repayments that no sale made: the shop paid the pool from its own wallet. */
const fromEarly = (a: Advance): Row[] =>
  splitRepayments(a)
    .filter((r) => r.orderId === null)
    .map((r) => ({
      key: `early:${r.txHash}:${r.logIndex}`,
      time: r.blockTime,
      block: r.blockNumber,
      logIndex: r.logIndex,
      desc: `Advance #${a.advanceId} repaid early`,
      amount: BigInt(r.amount),
      back: { kind: "early", amount: BigInt(r.amount) },
      txHash: r.txHash,
      tree: { amount: r.amount, principalPart: r.principalPart.toString(), feePart: r.feePart.toString(), sale: null },
    }));

const day = (t: number) => Math.floor(t / 86_400);

/** Rows shown in an open day before "Show all". */
const DAY_ROWS = 6;

type Filter = "all" | "back";

interface Group {
  day: number;
  rows: Row[];
  sales: number;
  volume: bigint;
  holdback: bigint;
}

/** Rows (newest first) into UTC days, each with its sale count, sales volume and holdback total. */
function groupByDay(rows: Row[]): Group[] {
  const out: Group[] = [];
  for (const r of rows) {
    let g = out[out.length - 1];
    if (!g || g.day !== day(r.time)) out.push((g = { day: day(r.time), rows: [], sales: 0, volume: 0n, holdback: 0n }));
    g.rows.push(r);
    if (r.back?.kind !== "out" && r.back?.kind !== "early") {
      g.sales += 1;
      g.volume += r.amount;
    }
    if (r.back && r.back.kind !== "out") g.holdback += r.back.amount;
  }
  return out;
}

function LedgerRow({ r, shop, open, onToggle }: { r: Row; shop: React.ReactNode; open: boolean; onToggle: () => void }) {
  const treeId = `ledger-tree-${r.key.replace(/[^a-z0-9]/gi, "")}`;
  return (
    <div>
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
          {r.back && r.back.kind !== "out" && r.tree ? (
            <button
              type="button"
              className={l.feeBtn}
              aria-expanded={open}
              aria-controls={open ? treeId : undefined}
              title={`${withUnit(exact(r.back.amount))} back to the pool. Show where it went`}
              onClick={onToggle}
            >
              <Chip variant="repaid">+{back(r.back.amount, "ledger")} back</Chip>
              <span className={l.feeChevron} aria-hidden="true">
                <ChevronGlyph />
              </span>
              <span className="ah-sr">{open ? "Hide" : "Show"} where this money went</span>
            </button>
          ) : r.back?.kind === "holdback" ? (
            <Chip variant="repaid">+{back(r.back.amount, "ledger")} back</Chip>
          ) : r.back?.kind === "out" ? (
            <span className="ah-label">Out</span>
          ) : null}
        </span>
        <span className={s.link}>
          <TxRef hash={r.txHash} compact />
        </span>
      </div>
      {open && r.tree && <SaleTree row={r.tree} id={treeId} shop={shop} />}
    </div>
  );
}

/**
 * The merchant's ledger, newest first, folded by UTC day. Each day is a bar with its date, sale count, volume
 * and what came back to the pool that day (holdback, or the shop paying early); the newest day starts open and a long day
 * shows its first rows until asked for all. A filter narrows the rows to the sales that paid holdback. A sale
 * with holdback carries the lime `+0.0080 BACK` chip: money that came back through that sale, linked to its
 * transaction.
 */
export function LedgerPanel({ merchant, index }: { merchant: string; index: string }) {
  const sales = useSales(merchant);
  const adv = useAdvance(merchant);
  const [filter, setFilter] = useState<Filter>("all");
  // Days the visitor toggled, against the default (newest open, the rest closed); and days expanded in full.
  const [toggled, setToggled] = useState<Set<number>>(new Set());
  const [full, setFull] = useState<Set<number>>(new Set());
  /** The sale whose repayment tree is open. */
  const [openTree, setOpenTree] = useState<string | null>(null);
  const shopName = useShopName(merchant) ?? shortAddress(merchant);
  const flip = (set: Set<number>, d: number) => {
    const n = new Set(set);
    if (n.has(d)) n.delete(d);
    else n.add(d);
    return n;
  };

  let body;
  let controls = null;
  if (sales.isPending) body = <Loading heights={[48, 48, 48]} />;
  else if (sales.isError && !sales.data) body = <RegionError error={sales.error} onRetry={() => sales.refetch()} />;
  else {
    const all = sales.data!.sales.map(fromSale);
    const a = adv.data?.advance;
    // The advance going out sits in the ledger in block order, if it falls within the page of sales shown.
    const oldest = all[all.length - 1];
    const onPage = (block: number) => !oldest || block >= oldest.block || !sales.data!.next;
    if (a) all.push(...[fromAdvance(a), ...fromEarly(a)].filter((r) => onPage(r.block)));
    all.sort((x, y) => y.block - x.block || y.logIndex - x.logIndex);

    const backCount = all.filter((r) => r.back?.kind === "holdback" || r.back?.kind === "early").length;
    const rows = filter === "back" ? all.filter((r) => r.back !== null) : all;
    const groups = groupByDay(rows);

    if (all.length > 0)
      controls = (
        <div className={s.ledgerBar}>
          <div className={s.segment} role="group" aria-label="Show">
            {(
              [
                ["all", `All · ${all.length}`],
                ["back", `Paid back · ${backCount}`],
              ] as const
            ).map(([f, label]) => (
              <Button key={f} size="small" kind={filter === f ? "ticket" : "outline"} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {label}
              </Button>
            ))}
          </div>
          <span className="ah-label">
            {groups.length} {groups.length === 1 ? "day" : "days"}
          </span>
        </div>
      );

    body =
      all.length === 0 ? (
        <Empty>No sales yet. Every sale through the Ahead checkout builds the history an offer is sized from.</Empty>
      ) : rows.length === 0 ? (
        <Empty>No sale has paid anything back yet. Once an advance is accepted, each sale&apos;s holdback lands here.</Empty>
      ) : (
        <div className={s.days}>
          {groups.map((g, gi) => {
            const open = (gi === 0) !== toggled.has(g.day);
            const shown = full.has(g.day) ? g.rows : g.rows.slice(0, DAY_ROWS);
            const id = `ledger-day-${g.day}`;
            return (
              <section key={g.day} className={s.dayGroup}>
                <button type="button" className={s.dayBar} aria-expanded={open} aria-controls={id} onClick={() => setToggled((t) => flip(t, g.day))}>
                  <span className={s.dayChevron} data-open={open}>
                    <ChevronGlyph />
                  </span>
                  <span className={s.dayDate}>{weekdayDayMonth(g.day * 86_400)}</span>
                  <span className={`${s.dayMeta} ah-label`}>
                    {g.sales} {g.sales === 1 ? "sale" : "sales"}
                  </span>
                  <span className={s.dayTotal}>{back(g.volume, "ledger")}</span>
                  <span className={s.dayBack}>{g.holdback > 0n && <Chip variant="repaid">+{back(g.holdback, "ledger")} back</Chip>}</span>
                </button>
                {open && (
                  <div id={id} className={s.rows}>
                    {shown.map((r) => (
                      <LedgerRow key={r.key} r={r} shop={shopName} open={openTree === r.key} onToggle={() => setOpenTree(openTree === r.key ? null : r.key)} />
                    ))}
                    {g.rows.length > shown.length && (
                      <button type="button" className={s.showAll} onClick={() => setFull((f) => flip(f, g.day))}>
                        Show all {g.rows.length} on {weekdayDayMonth(g.day * 86_400)}
                      </button>
                    )}
                  </div>
                )}
              </section>
            );
          })}
          {sales.data!.next && <p className={`${s.more} ah-label`}>Showing the latest {sales.data!.sales.length} sales</p>}
        </div>
      );
  }

  return (
    <Panel index={index} title="Ledger" right={<>Amounts in <span className="ah-case">tUSD8</span></>}>
      {controls}
      {body}
    </Panel>
  );
}
