import type { ButtonHTMLAttributes, ReactNode } from "react";
import s from "./Button.module.css";

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  children: ReactNode;
  /** Ticket (primary, one per region: it moves money or signs) or outline (secondary). */
  kind?: "ticket" | "outline";
  size?: "default" | "small";
  /** A single glyph in the stub left of the dashed rule: `→` or `+`. */
  glyph?: "→" | "+";
  /** Waiting for a block: the label is the pending copy and a dither swatch replaces the glyph. Never a spinner. */
  busy?: boolean;
}

/** Ahead's button: a notched slab (ticket) or a notched outline. Never a pill, never lime. */
export function Button({ children, kind = "ticket", size = "default", glyph, busy, disabled, className, ...rest }: Props) {
  const off = disabled && !busy;
  const cls = [s.button, kind === "outline" && s.outline, size === "small" && s.small, off && s.disabled, busy && s.busy, className]
    .filter(Boolean)
    .join(" ");
  return (
    <button type="button" {...rest} className={cls} disabled={disabled || busy} aria-busy={busy || undefined}>
      {(glyph || busy) && (
        <span className={s.stub} aria-hidden="true">
          {busy ? <span className={s.swatch} /> : glyph}
        </span>
      )}
      <span className={s.label}>{children}</span>
    </button>
  );
}
