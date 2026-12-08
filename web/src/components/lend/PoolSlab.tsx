"use client";

import { back, backVisible, blockNumber, exact, withUnit } from "@/lib/format";
import { sharePrice, totalAssets } from "@/lib/pool";
import s from "./Lend.module.css";
import type { PoolView } from "./usePoolState";

/**
 * The page's one slab: the pool total, then what's idle, what's out on advances and the share price. Figures
 * are pool figures, so they round down. A fresh pool reads 0.00 and teaches; it is not an error.
 */
export function PoolSlab({ v }: { v: PoolView }) {
  if (v.missing) {
    return (
      <section className={s.slab} aria-label="Pool">
        <span className={s.slabLabel}>Pool</span>
        <p className={s.slabTeach}>This network has no Ahead checkout set, so there is no pool to show.</p>
      </section>
    );
  }
  if (v.isError && !v.state) {
    return (
      <section className={s.slab} aria-label="Pool" role="alert">
        <span className={s.slabLabel}>Pool</span>
        <div className={s.slabError}>
          <span className={s.slabHatch} aria-hidden="true" />
          <span>
            Can&apos;t reach Aevum right now.{" "}
            <button type="button" className={s.slabRetry} onClick={() => v.refetch()}>
              Retry
            </button>
          </span>
        </div>
      </section>
    );
  }
  if (!v.state) {
    return (
      <section className={s.slab} aria-label="Pool" aria-busy="true">
        <span className={s.slabLabel}>Pool</span>
        <div className={s.slabBlock} style={{ height: 64 }} />
        <div className={s.slabPerf} aria-hidden="true" />
        <div className={s.slabBlock} style={{ height: 48 }} />
        <span className={s.slabReading}>{v.block ? `Reading Aevum · block ${blockNumber(Number(v.block))}` : "Reading Aevum"}</span>
      </section>
    );
  }

  const p = v.state;
  const total = totalAssets(p);
  const price = sharePrice(p);
  return (
    <section className={s.slab} aria-label="Pool">
      <span className={s.slabLabel}>Pool</span>
      <span className={`${s.slabTotal} ah-display`} title={withUnit(exact(total))}>
        {back(total, "headline")} <span className={s.slabUnit}>tUSD8</span>
      </span>
      {total === 0n && p.totalShares === 0n && (
        <p className={s.slabTeach}>The pool is empty. Deposits fund advances and earn the fee as sales repay them.</p>
      )}
      <div className={s.slabPerf} aria-hidden="true" />
      <dl className={s.stats}>
        <div className={s.stat}>
          <dt className={s.slabLabel}>Idle</dt>
          <dd className={s.statValue} title={withUnit(exact(p.idleCash))}>
            {backVisible(p.idleCash)}
          </dd>
        </div>
        <div className={s.stat}>
          <dt className={s.slabLabel}>Out on advances</dt>
          <dd className={s.statValue} title={withUnit(exact(p.outstandingPrincipal))}>
            {backVisible(p.outstandingPrincipal)}
          </dd>
        </div>
        <div className={s.stat}>
          <dt className={s.slabLabel}>Share price</dt>
          <dd className={s.statValue} title={`${exact(price)} tUSD8 per share`}>
            {back(price, "ledger")}
          </dd>
        </div>
      </dl>
      {v.paused && <p className={s.slabNote}>Deposits and new advances are paused by the pool owner. Withdrawals still work.</p>}
    </section>
  );
}
