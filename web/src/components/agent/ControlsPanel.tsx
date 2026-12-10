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
  const [showAll, setShowAll] = useState(false);

  if (reads.isPending) return <Loading heights={[200]} />;
  if (!state) return <RegionError error={reads.error} onRetry={() => reads.refetch()} />;

  const standing = now !== null ? agentStanding(state.revoked, state.expiry, now) : "active";
  const [variant, label, teach] = STANDING[standing];
  const l = state.limits;
  const agentLink = addressUrl(chainId, state.agent);
  const ses = watchdog.data?.session ?? null;
  const rootLink = ses ? addressUrl(chainId, ses.root) : null;
  const watching = Boolean(ses && !ses.revoked && (now === null || ses.validUntil > now));
  const dailyLimit = withUnit(back(BigInt(watchdog.data?.dailyPrincipalLimit ?? "0"), "headline"));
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
          The agent holds no money. The pool rejects any offer outside these limits, even from a stolen key.
        </p>
      </div>

      <div className={s.history}>
        <span className="ah-label">Who can switch it off</span>
        <dl className={s.keys}>
          <Key label={ownerIsAccount ? "Owner · smart account" : "Owner"} address={state.owner} power="Full control" chainId={chainId} />
          {ses && ownerIsAccount && (
            <Key
              label="Watchdog agent"
              address={ses.key}
              power={watching ? `Off switch only, to ${dayMonth(ses.validUntil)}` : "Off switch ended"}
              chainId={chainId}
            />
          )}
        </dl>
        {ses && ownerIsAccount && (
          <p className={s.teach}>
            The watchdog acts if someone else signs with the agent&apos;s key, or over {dailyLimit} is lent in a day. Only the
            owner&apos;s {rootLink ? <a href={rootLink} target="_blank" rel="noreferrer">root key</a> : "root key"} turns the agent back on.
          </p>
        )}
        {history.isPending ? (
          <Loading heights={[24, 24, 24]} />
        ) : history.isError ? (
          <p className={s.teach}>The history didn&apos;t load right now.</p>
        ) : history.data.length > 0 ? (
          <div className={s.log}>
            <ol className={s.actions}>
              {history.data.slice(0, showAll ? undefined : 3).map((a) => (
                <li key={a.hash} className={s.action} data-method={a.method}>
                  <span className={s.actionLabel}>
                    {a.label}
                    {a.by === "watchdog" ? " by the watchdog" : ""}
                  </span>
                  <span className={s.actionEnd}>
                    <span className={s.actionTime} title={`${clock(a.at)} UTC`}>
                      {dayMonth(a.at)}
                    </span>
                    <TxRef hash={a.hash} compact />
                  </span>
                </li>
              ))}
            </ol>
            {history.data.length > 3 && (
              <button type="button" className={s.more} aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
                {showAll ? "Show fewer" : `Show all ${history.data.length}`}
              </button>
            )}
          </div>
        ) : null}
      </div>
      </div>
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

/** One key and what it may do: label over the address, the power at the end of the row. */
function Key({ label, address, power, chainId }: { label: string; address: string; power: string; chainId: number }) {
  const url = addressUrl(chainId, address);
  return (
    <div className={s.key}>
      <dt>
        <span className="ah-label">{label}</span>
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" className={s.keyAddr}>
            {shortAddress(address)} <ExternalGlyph />
          </a>
        ) : (
          <span className={s.keyAddr}>{shortAddress(address)}</span>
        )}
      </dt>
      <dd>{power}</dd>
    </div>
  );
}
