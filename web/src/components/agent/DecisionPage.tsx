"use client";

import Link from "next/link";
import { useState } from "react";
import { HealthBadge } from "@/components/merchant/HealthBadge";
import { Empty, Loading, Panel, RegionError } from "@/components/merchant/Region";
import { clock, shortAddress, weekdayDayMonth } from "@/lib/format";
import { declineCopy } from "@/lib/merchant";
import { useDecisions, useShopName } from "@/lib/useAgent";
import s from "./Agent.module.css";
import { DecisionCard } from "./DecisionCard";
import { DecisionRow } from "./DecisionRow";
import rows from "./DecisionRow.module.css";

/**
 * One decision on its own page: the full card (the agent's words, the numbers it read, the outcome and the block
 * it read them at) beside the shop it was for, what that shop can do next, and its other requests. Read from
 * the agent's latest 100 decisions.
 */
export function DecisionPage({ id }: { id: number }) {
  const q = useDecisions();
  const d = q.data?.decisions.find((x) => x.id === id);
  const name = useShopName(d?.merchant);
  const [open, setOpen] = useState<number | null>(null);

  let body;
  if (q.isPending) body = <Panel><Loading heights={[240, 120]} /></Panel>;
  else if (q.isError && !q.data) body = <Panel><RegionError error={q.error} onRetry={() => q.refetch()} /></Panel>;
  else if (!d || !Number.isInteger(id))
    body = (
      <Panel>
        <Empty>Decision #{String(id)} isn&apos;t among the agent&apos;s latest 100 decisions. The full log is on the Agent page.</Empty>
      </Panel>
    );
  else {
    const offer = d.decision === "offer";
    const shopName = name ?? shortAddress(d.merchant);
    const others = q.data!.decisions.filter((x) => x.merchant === d.merchant && x.id !== d.id).slice(0, 5);
    const next = offer
      ? d.acceptTxHash
        ? "The shop accepted this offer on chain. Every sale through the checkout now repays it, at the holdback share, until it's repaid."
        : "The offer was valid for one hour from this decision. If the shop didn't accept it in time, it can ask for a new one."
      : `${declineCopy(d.reasons[0] ?? "", d.features)} The shop can ask again whenever its sales change; the agent reads them fresh each time.`;

    body = (
      <div className={s.detail}>
        <DecisionCard d={d} />
        <aside className={s.side}>
          <Panel title="The shop">
            <div className={s.sideBody}>
              <Link className={s.sideShop} href={`/merchants/${d.merchant}`}>
                {shopName} <span className="ah-glyph">→</span>
              </Link>
              <span className={s.time}>{shortAddress(d.merchant)}</span>
            </div>
          </Panel>
          <Panel title="What happens next">
            <p className={s.sideText}>{next}</p>
          </Panel>
          {others.length > 0 && (
            <Panel title="Its other requests" right={`${others.length} more`}>
              <ul className={rows.list}>
                {others.map((o) => (
                  <DecisionRow key={o.id} d={o} hideShop open={open === o.id} onToggle={() => setOpen(open === o.id ? null : o.id)} />
                ))}
              </ul>
            </Panel>
          )}
        </aside>
      </div>
    );
  }

  return (
    <main className={s.page}>
      <Link className={s.backLink} href="/agent">
        <span className="ah-glyph">←</span> Agent log
      </Link>
      <header className={s.head}>
        <div className={s.headText}>
          <span className="ah-label">
            Decision #{String(id)}
            {d ? ` · ${weekdayDayMonth(d.createdAt)} · ${clock(d.createdAt)}` : ""}
          </span>
          <h1 className={`${s.title} ah-display`}>
            {d ? `${d.decision === "offer" ? "Offer" : "Declined"} · ${name ?? shortAddress(d.merchant)}` : "Decision"}
          </h1>
        </div>
        <HealthBadge />
      </header>
      {body}
    </main>
  );
}
