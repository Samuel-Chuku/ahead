"use client";

import type { PoolRow } from "@/lib/agent";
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
export function SaleTree({
  row,
  shop,
  id,
}: {
  row: PoolRow;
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
