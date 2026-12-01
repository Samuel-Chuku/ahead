"use client";

import { useState } from "react";
import { blockNumber } from "@/lib/format";
import { useHealth } from "@/lib/useAgent";
import s from "./Merchant.module.css";

const LABEL = { ok: "Index ok", stale: "Index behind", rpc_down: "Aevum unreachable" } as const;

/**
 * The index's health: a resting chip with an 8px dot (ink when ok, a dashed ring when behind, a hatched
 * square when the RPC is down). Clicking it shows the cursors and the safe head.
 */
export function HealthBadge() {
  const { data, isError } = useHealth();
  const [open, setOpen] = useState(false);
  const status = isError ? "rpc_down" : (data?.status ?? "stale");
  const dot = status === "ok" ? s.dotOk : status === "stale" ? s.dotStale : s.dotDown;
  const text = isError ? "Agent unreachable" : `${LABEL[status]} · lag ${data?.lag ?? "…"}`;
  return (
    <div className={s.health}>
      <button type="button" className={s.healthChip} aria-expanded={open} onClick={() => setOpen((o) => !o)} onBlur={() => setOpen(false)}>
        <span className={`${s.dot} ${dot}`} aria-hidden="true" />
        {text}
      </button>
      {open && data && (
        <div className={s.tip} role="status">
          <span>Safe head · {data.safeHead === null ? "none yet" : blockNumber(data.safeHead)}</span>
          {Object.entries(data.cursors).map(([k, v]) => (
            <span key={k}>
              {k === "ahead" ? "Ahead events" : k === "tusd8" ? "tUSD8 transfers" : k} · {blockNumber(v)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
