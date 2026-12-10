import type { Purchase } from "./agent";

/** Purchases on one page of the buyer's list. */
export const PURCHASES_PAGE = 5;

/** All purchases, only those that repaid a shop's advance, or only those that went to the shop in full. */
export type PurchaseFilter = "all" | "repaid" | "shop";

type Row = Pick<Purchase, "merchant" | "amount" | "repayment">;

/** The figures beside the list, over everything loaded (never narrowed by the filter). */
export function purchaseTotals(rows: Row[]) {
  const repaid = rows.filter((r) => r.repayment);
  return {
    count: rows.length,
    repaidCount: repaid.length,
    spent: rows.reduce((t, r) => t + BigInt(r.amount), 0n),
    toPool: repaid.reduce((t, r) => t + BigInt(r.repayment!.amount), 0n),
    shops: [...new Set(rows.map((r) => r.merchant.toLowerCase()))],
  };
}

/** Rows matching the filter and, unless it is "all", the shop. Order is kept. */
export function filterPurchases<T extends Row>(rows: T[], filter: PurchaseFilter, shop: string): T[] {
  return rows.filter(
    (r) => (filter === "all" || (filter === "repaid") === Boolean(r.repayment)) && (shop === "all" || r.merchant.toLowerCase() === shop),
  );
}

/** One page, with the page number kept in range (the list can shrink under it when the wallet or filter changes). */
export function pageOf<T>(rows: T[], page: number, size = PURCHASES_PAGE) {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(Math.max(0, page), pages - 1);
  return { rows: rows.slice(at * size, (at + 1) * size), page: at, pages, from: rows.length === 0 ? 0 : at * size + 1, to: Math.min(rows.length, (at + 1) * size) };
}
