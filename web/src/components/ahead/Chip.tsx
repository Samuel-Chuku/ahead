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
