"use client";

import { useEffect, useState } from "react";
import { CopyGlyph } from "./glyphs";
import s from "./TxRef.module.css";

/** Copies `value` exactly. A ✓ replaces the glyph for a moment; status lives where it happened, never a toast. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1600);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <button
      type="button"
      className={s.copy}
      aria-label={done ? "Copied" : label}
      title={value}
      onClick={(e) => {
        e.stopPropagation();
        navigator.clipboard?.writeText(value).then(() => setDone(true), () => {});
      }}
    >
      {done ? <span className="ah-glyph" aria-hidden="true">✓</span> : <CopyGlyph />}
    </button>
  );
}
