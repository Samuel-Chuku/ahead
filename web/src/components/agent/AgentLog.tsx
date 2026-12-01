"use client";

import { useState } from "react";
import { ChevronGlyph } from "@/components/ahead/glyphs";
import { HealthBadge } from "@/components/merchant/HealthBadge";
import { Empty, Loading, Panel, RegionError } from "@/components/merchant/Region";
import type { Decision } from "@/lib/agent";
import { errorCopy } from "@/lib/merchant";
import { useDecisions, useHealth } from "@/lib/useAgent";
import s from "./Agent.module.css";
import { DecisionCard } from "./DecisionCard";

type Filter = "all" | "offer" | "decline";

/** The page's layout and filter, given the decisions. The live page and the preview both use it. */
export function AgentLogView({
  decisions,
  loading,
  error,
  onRetry,
  agentStatus,
}: {
  decisions: Decision[] | undefined;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  agentStatus?: string;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const shown = (decisions ?? []).filter((d) => filter === "all" || d.decision === filter);

  let body;
  if (loading) body = <Panel><Loading heights={[160, 160]} /></Panel>;
  else if (error && !decisions) body = <Panel><RegionError error={error} onRetry={onRetry} /></Panel>;
  else if (!decisions?.length)
    body = (
      <Panel>
        <Empty>No decisions yet. A merchant requests an offer from their page; every decision lands here, approved or declined.</Empty>
      </Panel>
    );
  else if (!shown.length)
    body = (
      <Panel>
        <Empty>{filter === "offer" ? "No offers in the latest decisions." : "No declines in the latest decisions."}</Empty>
      </Panel>
    );
  else body = shown.map((d) => <DecisionCard key={d.id} d={d} />);

  return (
    <main className={s.page}>
      <header className={s.head}>
        <div className={s.headText}>
          <span className="ah-label">Agent</span>
          <h1 className={`${s.title} ah-display`}>Agent log</h1>
        </div>
        <HealthBadge />
      </header>
      <p className={s.lede}>
        Every offer and decline the underwriting agent has made, with the numbers it decided on and its reasons in its own words. The rules are
        fixed; the agent only writes the explanation.
      </p>

      {agentStatus && agentStatus !== "ok" && agentStatus !== "expiring" && (
        <div className={s.paused} role="alert">
          <span className={s.hatch} aria-hidden="true" />
          <span>{errorCopy(`agent_${agentStatus}`)}</span>
        </div>
      )}

      <div className={s.filterRow}>
        <label className={s.field}>
          <span className="ah-label">Show</span>
          <span className={s.selectWrap}>
            <select className={s.select} value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
              <option value="all">All</option>
              <option value="offer">Offers</option>
              <option value="decline">Declines</option>
            </select>
            <span className={s.chevron} aria-hidden="true">
              <ChevronGlyph />
            </span>
          </span>
        </label>
        {decisions && decisions.length > 0 && (
          <span className={`ah-label ${s.count}`}>
            {shown.length} of the latest {decisions.length}
          </span>
        )}
      </div>

      <div className={s.list}>{body}</div>
    </main>
  );
}

/** /agent: the live decision log, newest first, refreshed every 15 seconds while the tab is visible. */
export function AgentLog() {
  const q = useDecisions();
  const health = useHealth();
  return (
    <AgentLogView
      decisions={q.data?.decisions}
      loading={q.isPending}
      error={q.error}
      onRetry={() => q.refetch()}
      agentStatus={health.data?.agent}
    />
  );
}
