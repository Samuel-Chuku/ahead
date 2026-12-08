import type { ReactNode } from "react";
import s from "./Chip.module.css";

/** The four ledger states, plus resting for plain facts. Repaid is the only lime chip. */
export type ChipVariant = "resting" | "owed" | "pending" | "repaid" | "blocked";

export function Chip({ variant = "resting", children }: { variant?: ChipVariant; children: ReactNode }) {
  const swatch = variant === "pending" || variant === "blocked";
  return (
    <span className={`${s.chip} ${variant === "resting" ? "" : s[variant]}`}>
      {swatch && <span className={s.swatch} aria-hidden="true" />}
      <span className={s.text}>{children}</span>
    </span>
  );
}

/** A tier, in its own ink: filled, with --ah-on-tier text. Not a ledger state, so never lime. */
export function TierChip({ tier, children }: { tier: string; children?: ReactNode }) {
  return (
    <span className={`${s.chip} ${s.tier}`} data-tier={tier}>
      <span className={s.text}>{children ?? `Tier ${tier}`}</span>
    </span>
  );
}

/** An agent decline, in the decline ink: filled, hatched swatch, --ah-on-tier text. Only for declines. */
export function DeclinedChip({ children }: { children?: ReactNode }) {
  return (
    <span className={`${s.chip} ${s.declined}`}>
      <span className={s.swatch} aria-hidden="true" />
      <span className={s.text}>{children ?? "Declined"}</span>
    </span>
  );
}
