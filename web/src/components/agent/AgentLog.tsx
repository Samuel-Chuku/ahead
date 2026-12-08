"use client";

import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ahead/Button";
import { HealthBadge } from "@/components/merchant/HealthBadge";
import { Empty, Loading, Panel, RegionError } from "@/components/merchant/Region";
import type { Decision } from "@/lib/agent";
import { errorCopy } from "@/lib/merchant";
import { useDecisions, useHealth } from "@/lib/useAgent";
import s from "./Agent.module.css";
import { ControlsPanel } from "./ControlsPanel";
import { DecisionCard, decisionAnchor } from "./DecisionCard";

type Filter = "all" | "offer" | "decline";

/** The page's layout and filter, given the decisions. The live page and the preview both use it. */
export function AgentLogView({
  decisions,
  loading,
  error,
  onRetry,
  agentStatus,
  controls,
}: {
  decisions: Decision[] | undefined;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  agentStatus?: string;
  /** The live page's permissions panel; the preview leaves it out (it reads the chain). */
  controls?: ReactNode;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const target = useHashTarget(decisions);
  const shown = (decisions ?? []).filter((d) => filter === "all" || d.decision === filter);
  const offers = (decisions ?? []).filter((d) => d.decision === "offer").length;
  const declines = (decisions ?? []).length - offers;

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
  else body = shown.map((d) => <DecisionCard key={d.id} d={d} highlight={target === decisionAnchor(d.id)} />);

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

      {controls}

      <div className={s.filterRow}>
        <div className={s.segment} role="group" aria-label="Show">
          {(
            [
              ["all", `All · ${decisions?.length ?? 0}`],
              ["offer", `Offers · ${offers}`],
              ["decline", `Declines · ${declines}`],
            ] as const
          ).map(([f, label]) => (
            <Button key={f} size="small" kind={filter === f ? "ticket" : "outline"} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {label}
            </Button>
          ))}
        </div>
        {decisions && decisions.length > 0 && <span className={`ah-label ${s.count}`}>Newest first · the latest {decisions.length}</span>}
      </div>

      <div className={s.list}>{body}</div>
    </main>
  );
}

/**
 * The decision named in the URL (#decision-12), once the log has loaded: it scrolls into view and is outlined.
 * Merchant pages link here right after the agent decides.
 */
function useHashTarget(decisions: Decision[] | undefined): string | null {
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setTarget(window.location.hash.slice(1) || null);
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const loaded = Boolean(decisions?.length);
  useEffect(() => {
    if (!target || !loaded) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(target)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, [target, loaded]);
  return target;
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
      controls={<ControlsPanel />}
    />
  );
}
