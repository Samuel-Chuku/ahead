"use client";

import { useEffect, useState } from "react";
import { Chip, type ChipVariant } from "@/components/ahead/Chip";
import { CopyButton } from "@/components/ahead/CopyButton";
import { ExternalGlyph } from "@/components/ahead/glyphs";
import { TxRef } from "@/components/ahead/TxRef";
import { Loading, RegionError } from "@/components/merchant/Region";
import { agentStanding, duration, timeLeft, type AgentStanding } from "@/lib/controls";
import { back, bpsPercent, clock, dayMonth, shortAddress, withUnit } from "@/lib/format";
import { addressUrl } from "@/lib/tx";
import s from "./Controls.module.css";
import { useWatchdog } from "@/lib/useAgent";
import { OwnerAccountPanel } from "./OwnerAccountPanel";
import { useControls } from "./useControls";

const STANDING: Record<AgentStanding, [ChipVariant, string, string]> = {
  active: ["resting", "Signing offers", "The agent may sign offers until its permission ends."],
  expiring: ["owed", "Expiring soon", "Under 48 hours left: the owner renews it with one setAgent."],
  expired: ["blocked", "Expired", "Its permission ran out. Every offer it signs is rejected until the owner renews it."],
  revoked: ["blocked", "Revoked", "The owner switched it off. Every offer it signs is rejected until the owner sets it again."],
};

/** The browser clock in unix seconds, ticking every minute; null until mounted so server and client agree. */
function useMinuteClock(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Math.floor(Date.now() / 1000));
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/**
 * What the agent may do, read from the pool contract on every visit: its permission and how long it has left,
 * the hard limits the contract checks on every offer it signs, and every time the owner revoked, renewed or
 * paused it, each linked to its transaction. The agent's controls, visible rather than claimed.
 */
export function ControlsPanel() {
  const { state, reads, history, chainId } = useControls();
  const now = useMinuteClock();
  const watchdog = useWatchdog();

  if (reads.isPending) return <Loading heights={[200]} />;
  if (!state) return <RegionError error={reads.error} onRetry={() => reads.refetch()} />;

  const standing = now !== null ? agentStanding(state.revoked, state.expiry, now) : "active";
  const [variant, label, teach] = STANDING[standing];
  const l = state.limits;
  const agentLink = addressUrl(chainId, state.agent);
  const ownerIsAccount = Boolean(watchdog.data?.session && watchdog.data.session.account.toLowerCase() === state.owner.toLowerCase());

  return (
    <section className={s.wrap} aria-labelledby="agent-controls">
      <h2 id="agent-controls" className={s.heading}>What the agent can and can&apos;t do</h2>
      <div className={s.panel}>
      <div className={s.permission} data-standing={standing}>
        <span className="ah-label">The agent&apos;s permission</span>
        <div className={s.stamps}>
          <Chip variant={variant}>{label}</Chip>
          <Chip variant={state.paused ? "blocked" : "resting"}>{state.paused ? "Pool paused" : "Pool open"}</Chip>
        </div>
        <div>
          <span className={`${s.big} ah-display`}>{now !== null && (standing === "active" || standing === "expiring") ? timeLeft(state.expiry - now) : "0 m"}</span>
          <span className={s.bigUnit}>left</span>
        </div>
        <p className={s.teach}>
          {teach} Ends {dayMonth(state.expiry)} · {clock(state.expiry).slice(0, 5)} UTC.
        </p>
        <dl className={s.who}>
          <div>
            <dt className="ah-label">Agent key</dt>
            <dd>
              {agentLink ? (
                <a href={agentLink} target="_blank" rel="noreferrer">
                  {shortAddress(state.agent)} <ExternalGlyph />
                </a>
              ) : (
                <>
                  {shortAddress(state.agent)} <CopyButton value={state.agent} label="Copy the agent's address" />
                </>
              )}
            </dd>
          </div>
          <div>
            <dt className="ah-label">Owner</dt>
            <dd>
              {shortAddress(state.owner)}
              {ownerIsAccount ? " · smart account" : ""}
            </dd>
          </div>
        </dl>
      </div>

      <div className={s.limits}>
        <span className="ah-label">Hard limits · the contract checks every offer</span>
        <dl className={s.grid}>
          <Limit label="Per shop" value={`≤ ${withUnit(back(l.maxPerMerchant, "headline"))}`} />
          <Limit label="All advances out" value={`≤ ${withUnit(back(l.maxExposure, "headline"))}`} />
          <Limit label="New per day" value={`≤ ${withUnit(back(l.dailyCap, "headline"))}`} />
          <Limit label="Fee" value={`${bpsPercent(l.minFeeBps)} to ${bpsPercent(l.maxFeeBps)}`} />
          <Limit label="Holdback" value={`${bpsPercent(l.minHoldbackBps)} to ${bpsPercent(l.maxHoldbackBps)}`} />
          <Limit label="Term" value={`${l.minTermDays} to ${l.maxTermDays} days`} />
          <Limit label="Offer valid for" value={`≤ ${duration(state.maxOfferTtl)}`} />
          <Limit label="Permission lasts" value={duration(Number(l.agentTtl))} />
        </dl>
        <p className={s.teach}>
          The agent key holds no money and can&apos;t move any. It only signs offers, and the pool rejects any offer outside these limits,
          from a stolen key as much as from the agent.
        </p>
      </div>

      <div className={s.history}>
        <span className="ah-label">The owner&apos;s controls, on chain</span>
        {history.isPending ? (
          <Loading heights={[40, 40, 40]} />
        ) : history.isError ? (
          <p className={s.teach}>The history didn&apos;t load right now. The permission and limits above are read from the chain.</p>
        ) : history.data.length === 0 ? (
          <p className={s.teach}>No revokes, pauses or renewals yet.</p>
        ) : (
          <ol className={s.actions}>
            {history.data.slice(0, 6).map((a) => (
              <li key={a.hash} className={s.action} data-method={a.method}>
                <span className={s.actionText}>
                  <span className={s.actionLabel}>
                    {a.label}
                    {a.by === "watchdog" ? " · by the watchdog" : ""}
                  </span>
                  <span className={s.actionTime}>
                    {dayMonth(a.at)} · {clock(a.at)}
                  </span>
                </span>
                <TxRef hash={a.hash} compact />
              </li>
            ))}
          </ol>
        )}
      </div>
      </div>
      <OwnerAccountPanel />
    </section>
  );
}

function Limit({ label, value }: { label: string; value: string }) {
  return (
    <div className={s.limit}>
      <dt className="ah-label">{label}</dt>
      <dd className={s.limitValue}>{value}</dd>
    </div>
  );
}
