"use client";

import type { PoolRow, Sale } from "@/lib/agent";
import {
  back,
  exact,
  percent,
  shortAddress,
  shortOrder,
  withUnit,
} from "@/lib/format";
import s from "./Lend.module.css";

/**
 * Where one repayment came from: the sale, the share of it that came back to the pool (principal and fee), and
 * the rest that went to the shop. A prepayment has no sale: the shop paid the pool directly.
 */
/** The parts of a repayment the tree draws: a pool row has them, and so does a sale that repaid an advance. */
export type TreeRow = Pick<PoolRow, "amount" | "principalPart" | "feePart" | "sale">;

/** A sale row (shop ledger, a buyer's purchases) as a tree row, when its holdback repaid an advance. */
export function saleTreeRow(x: Sale): TreeRow | null {
  if (!x.repayment) return null;
  return {
    amount: x.repayment.amount,
    principalPart: x.repayment.principalPart,
    feePart: x.repayment.feePart,
    sale: { orderId: x.orderId, payer: x.payer, amount: x.amount, holdback: x.holdback },
  };
}

export function SaleTree({
  row,
  shop,
  id,
}: {
  row: TreeRow;
  shop: React.ReactNode;
  id: string;
}) {
  const repaid = BigInt(row.amount);
  const principal = BigInt(row.principalPart ?? "0");
  const fee = BigInt(row.feePart ?? "0");

  if (!row.sale) {
    return (
      <div id={id} className={s.tree}>
        <Node
          label="Paid early"
          amount={repaid}
          note={<>{shop} paid the pool directly. No sale behind this one.</>}
        />
        <ul className={s.branches}>
          <li>
            <Node
              label="Principal"
              amount={principal}
              note="Back to lenders"
              repaid
            />
          </li>
          <li>
            <Node label="Fee" amount={fee} note="Lenders' income" repaid />
          </li>
        </ul>
      </div>
    );
  }

  const sale = BigInt(row.sale.amount);
  const toPool = BigInt(row.sale.holdback);
  const toShop = sale - toPool;
  return (
    <div id={id} className={s.tree}>
      <Node
        label="Sale"
        amount={sale}
        note={
          <>
            Buyer <span className={s.addr}>{shortAddress(row.sale.payer)}</span>{" "}
            · order{" "}
            <span className={s.addr}>{shortOrder(row.sale.orderId)}</span>
          </>
        }
      />
      <ul className={s.branches}>
        <li>
          <Node
            label={`To the pool · ${percent(toPool, sale)}`}
            amount={toPool}
            note="Taken at checkout, in the same transaction"
            repaid
          />
          <ul className={s.branches}>
            <li>
              <Node
                label="Principal"
                amount={principal}
                note="Back to lenders"
                repaid
              />
            </li>
            <li>
              <Node label="Fee" amount={fee} note="Lenders' income" repaid />
            </li>
          </ul>
        </li>
        <li>
          <Node
            label={`To the shop · ${percent(toShop, sale)}`}
            amount={toShop}
            note={shop}
          />
        </li>
      </ul>
    </div>
  );
}

function Node({
  label,
  amount,
  note,
  repaid,
}: {
  label: string;
  amount: bigint;
  note: React.ReactNode;
  repaid?: boolean;
}) {
  return (
    <div className={s.node}>
      <span className="ah-label">{label}</span>
      <span
        className={`${s.nodeAmount} ${repaid ? s.nodeRepaid : ""}`}
        title={withUnit(exact(amount))}
      >
        {back(amount, "ledger")}
      </span>
      <span className={s.nodeNote}>{note}</span>
    </div>
  );
}
