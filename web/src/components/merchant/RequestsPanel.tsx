"use client";

import { useState } from "react";
import { DecisionRow } from "@/components/agent/DecisionRow";
import rows from "@/components/agent/DecisionRow.module.css";
import { useDecisions } from "@/lib/useAgent";
import { Empty, Loading, Panel, RegionError } from "./Region";

/** How many of a shop's requests show; the rest are a click away on each decision's page. */
const SHOWN = 5;

/**
 * Every offer request this shop made, newest first, the latest five: each a strip that opens to the agent's
 * reasons, with a link to the decision's own page.
 */
export function RequestsPanel({ merchant, index, isOwner }: { merchant: string; index?: string; isOwner: boolean }) {
  const q = useDecisions();
  const [open, setOpen] = useState<number | null>(null);
  const mine = (q.data?.decisions ?? []).filter((d) => d.merchant === merchant.toLowerCase());
  const right = mine.length > SHOWN ? `Latest ${SHOWN} of ${mine.length}` : mine.length ? `${mine.length} so far` : undefined;

  let body;
  if (q.isPending) body = <Loading heights={[48, 48]} />;
  else if (q.isError && !q.data) body = <RegionError error={q.error} onRetry={() => q.refetch()} />;
  else if (mine.length === 0)
    body = <Empty>{isOwner ? "No requests yet. Each time you ask for an offer, the agent's answer lands here." : "This shop hasn't asked for an offer yet."}</Empty>;
  else
    body = (
      <ul className={rows.list}>
        {mine.slice(0, SHOWN).map((d) => (
          <DecisionRow key={d.id} d={d} hideShop open={open === d.id} onToggle={() => setOpen(open === d.id ? null : d.id)} />
        ))}
      </ul>
    );

  return (
    <Panel index={index} title="Offer requests" right={right}>
      {body}
    </Panel>
  );
}
