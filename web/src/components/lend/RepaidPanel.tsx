"use client";

import { useState } from "react";
import { Button } from "@/components/ahead/Button";
import { Chip } from "@/components/ahead/Chip";
import { TxRef } from "@/components/ahead/TxRef";
import { ChevronGlyph } from "@/components/ahead/glyphs";
import { Empty, Loading, Panel, RegionError } from "@/components/merchant/Region";
import m from "@/components/merchant/Merchant.module.css";
import { back, clock, exact, shortAddress, weekdayDayMonth, withUnit } from "@/lib/format";
import { usePoolLedger, useShopName } from "@/lib/useAgent";
import s from "./Lend.module.css";
import { SaleTree } from "./SaleTree";

const day = (t: number) => Math.floor(t / 86_400);
/** Repayments shown at first, and how many more each "Show more" adds. */
const FIRST = 8;
const PAGE = 20;

/**
 * The lender's view of the one idea: what has come back to the pool (from sales, or a shop paying early), the fee in it, and every
 * Repaid event with its transaction. Lime here is only realised money, each amount traceable to a row below.
 */
export function RepaidPanel({ index }: { index: string }) {
  const q = usePoolLedger();
  const [shop, setShop] = useState<string>("all");
  const [shownCount, setShownCount] = useState(FIRST);
  /** The repayment whose sale tree is open, by `txHash:logIndex`. */
  const [open, setOpen] = useState<string | null>(null);

  let body;
  if (q.isPending) body = <Loading heights={[48, 48, 48, 48]} />;
  else if (q.isError && !q.data) body = <RegionError error={q.error} onRetry={() => q.refetch()} />;
  else {
    const { totals } = q.data!;
    const all = q.data!.rows.filter((r) => r.kind === "repaid");
    const shops = [...new Set(all.map((r) => r.account.toLowerCase()))];
    const matching = shop === "all" ? all : all.filter((r) => r.account.toLowerCase() === shop);
    const rows = matching.slice(0, shownCount);
    const repaid = BigInt(totals.repaid);
    const fee = BigInt(totals.feeIncome);
    body = (
      <>
        <div className={s.totals}>
          <div className={s.totalBlock}>
            <span className="ah-label">Repaid by shops</span>
            {repaid > 0n ? (
              <span title={withUnit(exact(repaid))}>
                <Chip variant="repaid">
                  +{back(repaid, "ledger")} <span className="ah-case">tUSD8</span>
                </Chip>
              </span>
            ) : (
              <span className={s.zero}>0.0000 tUSD8</span>
            )}
          </div>
          <div className={s.totalBlock}>
            <span className="ah-label">Fee income</span>
            {fee > 0n ? (
              <span title={withUnit(exact(fee))}>
                <Chip variant="repaid">
                  +{back(fee, "ledger")} <span className="ah-case">tUSD8</span>
                </Chip>
              </span>
            ) : (
              <span className={s.zero}>0.0000 tUSD8</span>
            )}
          </div>
        </div>
        <div className={s.rulePerf} aria-hidden="true" />
        {shops.length > 1 && (
          <div className={s.repaidFilter} role="group" aria-label="Filter repayments by shop">
            {["all", ...shops].map((a) => (
              <Button
                key={a}
                size="small"
                kind={shop === a ? "ticket" : "outline"}
                aria-pressed={shop === a}
                onClick={() => {
                  setShop(a);
                  setShownCount(FIRST);
                }}
              >
                {a === "all" ? "All shops" : <ShopName address={a} />}
              </Button>
            ))}
          </div>
        )}
        {rows.length === 0 ? (
          <Empty>Nothing has come back yet. While a shop has an advance, a share of each of its sales repays the pool, and it lands here.</Empty>
        ) : (
          <div className={m.rows}>
            {rows.map((r, i) => {
              const fee = BigInt(r.feePart ?? "0");
              const key = `${r.txHash}:${r.logIndex}`;
              const isOpen = open === key;
              const treeId = `sale-tree-${i}`;
              const chip =
                r.sale === null ? (
                  <Chip variant="repaid">+{back(BigInt(r.amount), "ledger")} early</Chip>
                ) : fee >= 100n ? (
                  <Chip variant="repaid">+{back(fee, "ledger")} fee</Chip>
                ) : (
                  <Chip>Sale</Chip>
                );
              return (
                <div key={key}>
                  {(i === 0 || day(rows[i - 1]!.blockTime) !== day(r.blockTime)) && (
                    <div className={`${m.dateRow} ah-label`}>{weekdayDayMonth(r.blockTime)}</div>
                  )}
                  <div className={m.row}>
                    <span className={m.time}>{clock(r.blockTime)}</span>
                    <span className={m.desc}>
                      Advance #{r.advanceId} · <ShopName address={r.account} />
                      <span className={m.mobileRef}>
                        <TxRef hash={r.txHash} compact />
                      </span>
                    </span>
                    <span className={m.amount} title={withUnit(exact(BigInt(r.amount)))}>
                      {back(BigInt(r.amount), "ledger")}
                    </span>
                    <span className={m.back}>
                      {r.sale === undefined ? (
                        // An agent from before repayments carried their sale: nothing to open.
                        fee >= 100n && <span title={`${withUnit(exact(fee))} fee in this repayment`}>{chip}</span>
                      ) : (
                        <button
                          type="button"
                          className={s.feeBtn}
                          aria-expanded={isOpen}
                          aria-controls={isOpen ? treeId : undefined}
                          title={`${withUnit(exact(fee))} fee in this repayment. Show where it came from`}
                          onClick={() => setOpen(isOpen ? null : key)}
                        >
                          {chip}
                          <span className={s.feeChevron} aria-hidden="true">
                            <ChevronGlyph />
                          </span>
                          <span className="ah-sr">{isOpen ? "Hide" : "Show"} where this repayment came from</span>
                        </button>
                      )}
                    </span>
                    <span className={m.link}>
                      <TxRef hash={r.txHash} compact />
                    </span>
                  </div>
                  {isOpen && r.sale !== undefined && <SaleTree row={r} id={treeId} shop={<ShopName address={r.account} />} />}
                </div>
              );
            })}
          </div>
        )}
        {matching.length > 0 && (
          <div className={s.repaidFoot}>
            <span className="ah-label">
              Latest {rows.length} of {matching.length}
            </span>
            {matching.length > rows.length && (
              <Button kind="outline" size="small" onClick={() => setShownCount((n) => n + PAGE)}>
                Show {Math.min(PAGE, matching.length - rows.length)} more
              </Button>
            )}
          </div>
        )}
      </>
    );
  }

  return (
    <Panel index={index} title="Repaid to the pool" right={<>Amounts in <span className="ah-case">tUSD8</span></>}>
      {body}
    </Panel>
  );
}

/** A shop's name, or its short address. */
function ShopName({ address }: { address: string }) {
  return <>{useShopName(address) ?? shortAddress(address)}</>;
}
