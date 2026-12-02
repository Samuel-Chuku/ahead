"use client";

import type { ReactNode } from "react";
import { AgentError } from "@/lib/agent";
import { blockNumber } from "@/lib/format";
import { errorCopy } from "@/lib/merchant";
import { useHealth } from "@/lib/useAgent";
import s from "./Merchant.module.css";

/** A panel: surface, radius 20, a two-digit index before the title, an optional label on the right. */
export function Panel({ index, title, right, children, className }: { index?: string; title?: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`${s.panel} ${className ?? ""}`} aria-label={title}>
      {title && (
        <header className={s.panelHead}>
          <h2 className={s.panelTitle}>
            {index && <span className={s.index}>{index}</span>}
            {title}
          </h2>
          {right && <span className="ah-label">{right}</span>}
        </header>
      )}
      {children}
    </section>
  );
}

/**
 * Loading: the region keeps its final geometry, with dithered blocks at the real sizes and the latest block
 * being read. No shimmer, no spinner.
 */
export function Loading({ heights }: { heights: number[] }) {
  const health = useHealth();
  const head = health.data?.safeHead;
  return (
    <div className={s.loading} aria-busy="true">
      {heights.map((h, i) => (
        <div key={i} className={s.block} style={{ height: h }} />
      ))}
      <span className={s.reading}>{head ? `Reading Aevum · block ${blockNumber(head)}` : "Reading Aevum"}</span>
    </div>
  );
}

/** Error inside the region that failed: a hatch swatch, what happened, what to do, and retry if it can. */
export function RegionError({ error, onRetry, asOfBlock, what: given }: { error: unknown; onRetry?: () => void; asOfBlock?: number; what?: string }) {
  const code = error instanceof AgentError ? error.code : "unreachable";
  const what = given ?? (code === "unreachable" ? "Can't reach the Ahead agent right now." : errorCopy(code));
  return (
    <div className={s.error} role="alert">
      <span className={s.hatch} aria-hidden="true" />
      <span className={s.errorWhat}>{what}</span>
      {asOfBlock !== undefined && <span className={s.errorNext}>Figures shown are from block {blockNumber(asOfBlock)}.</span>}
      {onRetry && (
        <button type="button" className={s.retry} onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

/** Empty: a teaching sentence and at most one action. */
export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className={s.empty}>
      <p className={s.teach}>{children}</p>
      {action}
    </div>
  );
}
