"use client";

import Link from "next/link";
import { useState } from "react";
import { useAccount } from "wagmi";
import { Button } from "@/components/ahead/Button";
import { Chip } from "@/components/ahead/Chip";
import { TxRef } from "@/components/ahead/TxRef";
import { ChevronGlyph } from "@/components/ahead/glyphs";
import { SaleTree, saleTreeRow } from "@/components/lend/SaleTree";
import l from "@/components/lend/Lend.module.css";
import { Empty, Loading, Panel, RegionError } from "@/components/merchant/Region";
import type { Purchase } from "@/lib/agent";
import { back, clock, dayMonth, exact, shortAddress, withUnit } from "@/lib/format";
import { filterPurchases, pageOf, purchaseTotals, type PurchaseFilter } from "@/lib/purchases";
import { usePurchases, useShopName } from "@/lib/useAgent";
import s from "./Shop.module.css";

const keyOf = (r: Purchase) => `${r.txHash}:${r.logIndex}`;

/**
 * The connected wallet's own purchases through the Ahead checkout: its totals on one side, and a short page of
 * purchases on the other, newest first. A purchase that repaid its shop's advance carries the lime chip, which
 * opens the same tree as the Lend page.
 */
export function PurchasesPanel({ index, payer }: { index: string; /** Show this wallet instead of the connected one. */ payer?: string }) {
  const { address: connected } = useAccount();
  const address = payer ?? connected;
  const q = usePurchases(address);

  let body;
  if (!address) body = <Empty>Connect a wallet to see what it bought here, and which of those purchases repaid a shop&apos;s advance.</Empty>;
  else if (q.isPending) body = <Loading heights={[48, 48, 48]} />;
  else if (q.isError && !q.data) body = <RegionError error={q.error} onRetry={() => q.refetch()} />;
  else if (q.data!.purchases.length === 0) body = <Empty>No purchases yet. Your first order above lands here.</Empty>;
  else body = <Purchases key={address} all={q.data!.purchases} more={Boolean(q.data!.next)} />;

  return (
    <Panel index={index} title="Your purchases" right={<>Amounts in <span className="ah-case">tUSD8</span></>}>
      {body}
    </Panel>
  );
}

function Purchases({ all, more }: { all: Purchase[]; /** The wallet has older purchases than these. */ more: boolean }) {
  const [filter, setFilter] = useState<PurchaseFilter>("all");
  const [shop, setShop] = useState("all");
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState<string | null>(null);

  const t = purchaseTotals(all);
  const matching = filterPurchases(all, filter, shop);
  const page = pageOf(matching, at);
  const go = (n: number) => {
    setAt(n);
    setOpen(null);
  };
  const filters: [PurchaseFilter, string, number][] = [
    ["all", "All", t.count],
    ["repaid", "Repaid an advance", t.repaidCount],
    ["shop", "All to the shop", t.count - t.repaidCount],
  ];

  return (
    <div className={s.purchases}>
      <dl className={s.buyTotals}>
        <div>
          <dt className="ah-label">{more ? `Spent, last ${t.count}` : "Spent"}</dt>
          <dd className={s.buySpent} title={withUnit(exact(t.spent))}>
            {back(t.spent, "headline")}
          </dd>
        </div>
        {t.toPool > 0n && (
          <div>
            <dt className="ah-label">Repaid shops&apos; advances</dt>
            <dd title={withUnit(exact(t.toPool))}>
              <Chip variant="repaid">+{back(t.toPool, "ledger")}</Chip>
            </dd>
          </div>
        )}
      </dl>

      <div className={s.buyList}>
        {((t.repaidCount > 0 && t.repaidCount < t.count) || t.shops.length > 1) && (
          <div className={s.buyBar}>
            {t.repaidCount > 0 && t.repaidCount < t.count && (
              <div className={s.buyFilters} role="group" aria-label="Filter purchases">
                {filters.map(([f, label, n]) => (
                  <Button
                    key={f}
                    size="small"
                    kind={filter === f ? "ticket" : "outline"}
                    aria-pressed={filter === f}
                    onClick={() => {
                      setFilter(f);
                      go(0);
                    }}
                  >
                    {label} · {n}
                  </Button>
                ))}
              </div>
            )}
            {t.shops.length > 1 && (
              <select
                className={s.buyShop}
                aria-label="Shop"
                value={shop}
                onChange={(e) => {
                  setShop(e.target.value);
                  go(0);
                }}
              >
                <option value="all">All shops</option>
                {t.shops.map((a) => (
                  <ShopOption key={a} address={a} />
                ))}
              </select>
            )}
          </div>
        )}

        {page.rows.length === 0 ? (
          <Empty>No purchases match this filter.</Empty>
        ) : (
          page.rows.map((r) => (
            <PurchaseRow key={keyOf(r)} r={r} open={open === keyOf(r)} onToggle={() => setOpen(open === keyOf(r) ? null : keyOf(r))} />
          ))
        )}

        {page.pages > 1 && (
          <div className={s.buyFoot}>
            <span className="ah-label">
              {page.from}–{page.to} of {matching.length}
            </span>
            <div className={s.buyFilters}>
              <Button size="small" kind="outline" disabled={page.page === 0} onClick={() => go(page.page - 1)}>
                Newer
              </Button>
              <Button size="small" kind="outline" disabled={page.page === page.pages - 1} onClick={() => go(page.page + 1)}>
                Older
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ShopOption({ address }: { address: string }) {
  const name = useShopName(address);
  return <option value={address}>{name ?? shortAddress(address)}</option>;
}

function PurchaseRow({ r, open, onToggle }: { r: Purchase; open: boolean; onToggle: () => void }) {
  const name = useShopName(r.merchant) ?? shortAddress(r.merchant);
  const tree = saleTreeRow(r);
  const treeId = `purchase-tree-${r.txHash.slice(2, 14)}-${r.logIndex}`;
  const repaid = r.repayment ? BigInt(r.repayment.amount) : 0n;
  return (
    <div className={s.buyItem}>
      <div className={s.buyRow}>
        <Link href={`/merchants/${r.merchant}`} className={s.buyName}>
          {name}
        </Link>
        <span className={s.buyWhen} title={`${clock(r.blockTime)} UTC`}>
          {dayMonth(r.blockTime)} · {clock(r.blockTime).slice(0, 5)}
        </span>
        <span className={s.buyBack}>
          {tree && (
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
          )}
        </span>
        <span className={s.buyAmount} title={withUnit(exact(BigInt(r.amount)))}>
          {back(BigInt(r.amount), "ledger")}
        </span>
        <span className={s.buyLink}>
          <TxRef hash={r.txHash} compact />
        </span>
      </div>
      {open && tree && (
        <div className={s.buyTree}>
          <SaleTree row={tree} id={treeId} shop={name} />
        </div>
      )}
    </div>
  );
}
