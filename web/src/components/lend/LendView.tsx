"use client";

import { HealthBadge } from "@/components/merchant/HealthBadge";
import { LendPanel } from "./LendPanel";
import s from "./Lend.module.css";
import { PoolSlab } from "./PoolSlab";
import { RepaidPanel } from "./RepaidPanel";
import { usePoolState } from "./usePoolState";

/**
 * /lend: the pool (the page's one slab) and what has come back to it on the left, deposit and withdraw on
 * the right. Under 960px: header, pool, lend, repaid.
 */
export function LendView() {
  const v = usePoolState();
  return (
    <main className={s.page}>
      <header className={s.head}>
        <div className={s.headText}>
          <span className="ah-label">Lend</span>
          <h1 className={`${s.title} ah-display`}>The Ahead pool</h1>
        </div>
        <HealthBadge />
      </header>
      <p className={s.lede}>
        Lenders fund the pool; the agent sizes advances to shops from their sales history; every sale through the Ahead checkout sends a share back
        until the advance and its fee are repaid.
      </p>

      <div className={s.cols}>
        <div className={s.col}>
          <PoolSlab v={v} />
          <div className={s.orderRepaid}>
            <RepaidPanel index="03" />
          </div>
        </div>
        <div className={`${s.col} ${s.orderLend}`}>
          <LendPanel v={v} index="02" />
        </div>
      </div>
    </main>
  );
}
