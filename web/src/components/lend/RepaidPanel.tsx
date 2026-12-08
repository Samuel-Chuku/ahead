"use client";

import { Chip } from "@/components/ahead/Chip";
import { TxRef } from "@/components/ahead/TxRef";
import { Empty, Loading, Panel, RegionError } from "@/components/merchant/Region";
import m from "@/components/merchant/Merchant.module.css";
import { back, clock, exact, shortAddress, weekdayDayMonth, withUnit } from "@/lib/format";
import { usePoolLedger, useShopName } from "@/lib/useAgent";
import s from "./Lend.module.css";

const day = (t: number) => Math.floor(t / 86_400);

/**
 * The lender's view of the one idea: what has come back to the pool through sales, the fee in it, and every
 * Repaid event with its transaction. Lime here is only realised money, each amount traceable to a row below.
 */
export function RepaidPanel({ index }: { index: string }) {
  const q = usePoolLedger();

  let body;
  if (q.isPending) body = <Loading heights={[48, 48, 48, 48]} />;
  else if (q.isError && !q.data) body = <RegionError error={q.error} onRetry={() => q.refetch()} />;
  else {
    const { totals } = q.data!;
    const rows = q.data!.rows.filter((r) => r.kind === "repaid");
    const repaid = BigInt(totals.repaid);
    const fee = BigInt(totals.feeIncome);
    body = (
      <>
        <div className={s.totals}>
          <div className={s.totalBlock}>
            <span className="ah-label">Repaid through sales</span>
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
        {rows.length === 0 ? (
          <Empty>Nothing has come back yet. While a shop has an advance, a share of each of its sales repays the pool, and it lands here.</Empty>
        ) : (
          <div className={m.rows}>
            {rows.map((r, i) => {
              const fee = BigInt(r.feePart ?? "0");
              return (
                <div key={`${r.txHash}:${r.logIndex}`}>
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
                      {fee >= 100n ? (
                        <span title={`${withUnit(exact(fee))} fee in this repayment`}>
                          <Chip variant="repaid">+{back(fee, "ledger")} fee</Chip>
                        </span>
                      ) : null}
                    </span>
                    <span className={m.link}>
                      <TxRef hash={r.txHash} compact />
                    </span>
                  </div>
                </div>
              );
            })}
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
