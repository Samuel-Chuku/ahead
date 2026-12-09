"use client";

import { useEffect, useRef, useState } from "react";
import s from "./LiveAdvance.module.css";

/** Counts from the last shown value to `to` over `ms`, eased; jumps straight there when motion is reduced. */
function useTicker(to: number, ms = 1200) {
  const [n, setN] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const start = from.current;
    if (start === to || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      from.current = to;
      setN(to);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const frame = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      const eased = 1 - Math.pow(1 - k, 3);
      setN(Math.round(start + (to - start) * eased));
      if (k < 1) raf = requestAnimationFrame(frame);
      else from.current = to;
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [to, ms]);
  return n;
}

/**
 * An open advance as a live bar: a pulsing dot and "Advance ongoing", then the share repaid filling in ink with
 * stripes that keep moving while sales repay it, and the percentage ticking up at the fill's edge. Ink, not lime:
 * the lime cells, each linked to its sale, live on the shop page. Behind pace, it stops moving and turns hatched.
 */
export function LiveAdvance({ pct, advanceId, late }: { pct: number; advanceId: string; late?: boolean }) {
  const shown = useTicker(pct);
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setGrown(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const width = grown ? pct : 0;
  return (
    <span
      className={s.live}
      data-late={late ? "" : undefined}
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-label={`Advance #${advanceId}, ${pct}% repaid${late ? ", behind pace" : ""}`}
    >
      <span className={s.head} aria-hidden="true">
        <span className={s.pulse} />
        {late ? "Advance behind" : "Advance ongoing"}
      </span>
      <span className={s.track} aria-hidden="true">
        <span className={s.fill} style={{ width: `${width}%` }}>
          {pct >= 28 && <span className={s.tickerIn}>{shown}%</span>}
        </span>
        {pct < 28 && <span className={s.tickerOut}>{shown}%</span>}
      </span>
    </span>
  );
}
