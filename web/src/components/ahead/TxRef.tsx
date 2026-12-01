"use client";

import type { ReactNode } from "react";
import { useNetwork } from "@/lib/network";
import { txRef } from "@/lib/tx";
import { CopyButton } from "./CopyButton";
import { ExternalGlyph } from "./glyphs";
import s from "./TxRef.module.css";

/**
 * A transaction, wherever one appears. On Aevum testnet: a link to the explorer ending in ↗ (the external
 * SVG). On the fork or local anvil, where there is no explorer: the short hash and a copy button that copies
 * the exact hash. The full hash is always in the tooltip. No page checks the network itself.
 *
 * `children` is the text that leads into the reference (`+0.008000 tUSD8 · order 7c1e… · 14:02:31`,
 * `Closed at block 4,540,002`). Without it, the short hash is the text. `withHash` also shows the short hash
 * after the text when there is a link (`Advance #3 · 0x9f3a…d04e ↗`); without a link the hash is always shown.
 */
export function TxRef({
  hash,
  children,
  withHash,
  compact,
  className,
}: {
  hash: string;
  children?: ReactNode;
  withHash?: boolean;
  /** Icon only, for the ledger's 24px link column: the external glyph, or the copy button without a link. */
  compact?: boolean;
  className?: string;
}) {
  const { net } = useNetwork();
  const ref = txRef(net.chain.id, hash);
  if (compact) {
    return ref.url ? (
      <a className={`${s.ref} ${s.link} ${className ?? ""}`} href={ref.url} target="_blank" rel="noreferrer" title={ref.full}>
        <ExternalGlyph />
        <span className="ah-sr">View transaction</span>
      </a>
    ) : (
      <CopyButton value={ref.full} label={`Copy transaction hash ${ref.short}`} />
    );
  }
  if (ref.url) {
    return (
      <a className={`${s.ref} ${s.link} ${className ?? ""}`} href={ref.url} target="_blank" rel="noreferrer" title={ref.full}>
        {children === undefined ? ref.short : withHash ? <>{children} · {ref.short}</> : children}
        <ExternalGlyph />
        <span className="ah-sr">(opens the explorer)</span>
      </a>
    );
  }
  return (
    <span className={`${s.ref} ${className ?? ""}`} title={ref.full}>
      {children && <span>{children} ·</span>}
      <span>{ref.short}</span>
      <CopyButton value={ref.full} label="Copy transaction hash" />
    </span>
  );
}
