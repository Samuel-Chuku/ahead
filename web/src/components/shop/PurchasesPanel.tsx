"use client";

import Link from "next/link";
import { useState } from "react";
import { useAccount } from "wagmi";
import { Chip } from "@/components/ahead/Chip";
import { TxRef } from "@/components/ahead/TxRef";
import { ChevronGlyph } from "@/components/ahead/glyphs";
import { SaleTree, saleTreeRow } from "@/components/lend/SaleTree";
import l from "@/components/lend/Lend.module.css";
import m from "@/components/merchant/Merchant.module.css";
import { Empty, Loading, Panel, RegionError } from "@/components/merchant/Region";
import type { Purchase } from "@/lib/agent";
import { back, clock, exact, shortAddress, weekdayDayMonth, withUnit } from "@/lib/format";
import { usePurchases, useShopName } from "@/lib/useAgent";
import s from "./Shop.module.css";

const day = (t: number) => Math.floor(t / 86_400);

/**
 * The connected wallet's own purchases through the Ahead checkout, newest first: which shop each one paid, and
 * whether it repaid that shop's advance. A purchase that did opens the same tree as the Lend page (the sale, the
 * share that went to the pool as principal and fee, the rest to the shop); one made while the shop had no
 * advance went to the shop in full.
 */
export function PurchasesPanel({ index, payer }: { index: string; /** Show this wallet instead of the connected one. */ payer?: string }) {
  const { address: connected } = useAccount();
  const address = payer ?? connected;
  const q = usePurchases(address);
  const [open, setOpen] = useState<string | null>(null);

  let body;
  let right = null;
  if (!address) body = <Empty>Connect a wallet to see what it bought here, and which of those purchases repaid a shop&apos;s advance.</Empty>;
  else if (q.isPending) body = <Loading heights={[48, 48, 48]} />;
  else if (q.isError && !q.data) body = <RegionError error={q.error} onRetry={() => q.refetch()} />;
  else {
    const rows = q.data!.purchases;
    const repaying = rows.filter((r) => r.repayment);
    const toPool = repaying.reduce((t, r) => t + BigInt(r.repayment!.amount), 0n);
    const spent = rows.reduce((t, r) => t + BigInt(r.amount), 0n);
    right = (
      <>
        {rows.length} {rows.length === 1 ? "purchase" : "purchases"} · <span className="ah-case">tUSD8</span>
      </>
    );
    body =
      rows.length === 0 ? (
        <Empty>
          This wallet hasn&apos;t bought anything through the Ahead checkout yet. Your first order above lands here, with the shop it paid and
          whether it repaid an advance.
        </Empty>
      ) : (
        <>
          <p className={s.purchaseSummary}>
            {withUnit(back(spent, "headline"))} spent at {new Set(rows.map((r) => r.merchant)).size}{" "}
            {new Set(rows.map((r) => r.merchant)).size === 1 ? "shop" : "shops"}.{" "}
            {repaying.length > 0 ? (
              <>
                {repaying.length} of {rows.length} repaid a shop&apos;s advance:{" "}
                <span title={withUnit(exact(toPool))}>{withUnit(back(toPool, "ledger"))}</span> went back to the pool.
              </>
            ) : (
              <>None repaid an advance: those shops had no advance open, so each sale went to the shop in full.</>
            )}
          </p>
          <div className={m.rows}>
            {rows.map((r, i) => (
              <PurchaseRow
                key={`${r.txHash}:${r.logIndex}`}
                r={r}
                first={i === 0 || day(rows[i - 1]!.blockTime) !== day(r.blockTime)}
                open={open === `${r.txHash}:${r.logIndex}`}
                onToggle={() => setOpen(open === `${r.txHash}:${r.logIndex}` ? null : `${r.txHash}:${r.logIndex}`)}
              />
            ))}
          </div>
          {q.data!.next && <p className={`${m.more} ah-label`}>Showing the latest {rows.length} purchases</p>}
        </>
      );
  }

  return (
    <Panel index={index} title="Your purchases" right={right}>
      {body}
    </Panel>
  );
}

function PurchaseRow({ r, first, open, onToggle }: { r: Purchase; first: boolean; open: boolean; onToggle: () => void }) {
  const name = useShopName(r.merchant) ?? shortAddress(r.merchant);
  const tree = saleTreeRow(r);
  const treeId = `purchase-tree-${r.txHash.slice(2, 14)}-${r.logIndex}`;
  const repaid = r.repayment ? BigInt(r.repayment.amount) : 0n;
  return (
    <div>
      {first && <div className={`${m.dateRow} ah-label`}>{weekdayDayMonth(r.blockTime)}</div>}
      <div className={m.row}>
        <span className={m.time}>{clock(r.blockTime)}</span>
        <span className={m.desc}>
          <Link href={`/merchants/${r.merchant}`}>{name}</Link>
          {r.repayment ? ` · advance #${r.repayment.advanceId}` : " · no advance open"}
          <span className={m.mobileRef}>
            <TxRef hash={r.txHash} compact />
          </span>
        </span>
        <span className={m.amount} title={withUnit(exact(BigInt(r.amount)))}>
          {back(BigInt(r.amount), "ledger")}
        </span>
        <span className={m.back}>
          {tree ? (
            <button
              type="button"
              className={l.feeBtn}
              aria-expanded={open}
              aria-controls={open ? treeId : undefined}
              title={`${withUnit(exact(repaid))} of this purchase repaid ${name}'s advance. Show where it went`}
              onClick={onToggle}
            >
              <Chip variant="repaid">+{back(repaid, "ledger")} back</Chip>
              <span className={l.feeChevron} aria-hidden="true">
                <ChevronGlyph />
              </span>
              <span className="ah-sr">{open ? "Hide" : "Show"} where this purchase went</span>
            </button>
          ) : (
            <span className="ah-label">To the shop</span>
          )}
        </span>
        <span className={m.link}>
          <TxRef hash={r.txHash} compact />
        </span>
      </div>
      {open && tree && <SaleTree row={tree} id={treeId} shop={name} />}
    </div>
  );
}
