"use client";

import { useEffect, useState } from "react";
import { Chip } from "@/components/ahead/Chip";
import { ExternalGlyph } from "@/components/ahead/glyphs";
import { TxRef } from "@/components/ahead/TxRef";
import { timeLeft } from "@/lib/controls";
import { clock, dayMonth, shortAddress } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import { addressUrl } from "@/lib/tx";
import { useWatchdog } from "@/lib/useAgent";
import s from "./Controls.module.css";

/** What the watchdog's session can never do, in the owner's words. */
const CANT = ["Turn the agent back on", "Unpause the pool", "Change the limits", "Write off an advance", "Move ownership or money"];

function useNow(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const t = () => setNow(Math.floor(Date.now() / 1000));
    t();
    const id = setInterval(t, 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/**
 * Who can switch the agent off. The pool's owner is an ERC-4337 smart account (Aevum's EntryPoint v0.7): one root
 * key holds full control, and the watchdog agent holds a session key that may call only revokeAgent() and pause()
 * on the pool, until it expires or the root revokes it. Its rules and every action it took, with transactions.
 * Hidden until the owner is the account (the agent's /watchdog reports no session).
 */
export function OwnerAccountPanel() {
  const q = useWatchdog();
  const now = useNow();
  const { net } = useNetwork();
  const w = q.data;
  const ses = w?.session;
  if (!ses || ses.owner.toLowerCase() !== ses.account.toLowerCase()) return null;

  const expired = now !== null && ses.validUntil <= now;
  const state = ses.revoked ? "Session revoked" : expired ? "Session expired" : w.armed ? "Watching" : "Not watching";
  const link = (a: string) => {
    const url = addressUrl(net.chain.id, a);
    return url ? (
      <a href={url} target="_blank" rel="noreferrer">
        {shortAddress(a)} <ExternalGlyph />
      </a>
    ) : (
      shortAddress(a)
    );
  };

  return (
    <section className={s.wrap} aria-labelledby="owner-account">
      <h2 id="owner-account" className={s.heading}>
        Who can switch it off
      </h2>
      <div className={s.panel}>
        <div className={s.permission}>
          <span className="ah-label">The owner · a smart account</span>
          <div className={s.stamps}>
            <Chip variant="resting">ERC-4337</Chip>
            <Chip variant="resting">EntryPoint v0.7</Chip>
          </div>
          <p className={s.teach}>
            The pool&apos;s owner is a smart account, not a single key. Its root key can do everything. Every other power is a session: a key
            that may call only named functions, until a set time, and that the root can end at once.
          </p>
          <dl className={s.who}>
            <div>
              <dt className="ah-label">Smart account</dt>
              <dd>{link(ses.account)}</dd>
            </div>
            <div>
              <dt className="ah-label">Root key</dt>
              <dd>{link(ses.root)}</dd>
            </div>
          </dl>
        </div>

        <div className={s.limits}>
          <span className="ah-label">The watchdog&apos;s session key · {link(ses.key)}</span>
          <div className={s.stamps}>
            <Chip variant={ses.revoked || expired ? "blocked" : "resting"}>{state}</Chip>
            {!ses.revoked && !expired && now !== null && <Chip variant="owed">{timeLeft(ses.validUntil - now)} left</Chip>}
          </div>
          <dl className={s.grid}>
            <div className={s.limit}>
              <dt className="ah-label">May call, on the pool</dt>
              <dd className={s.limitValue}>{ses.selectorNames.join(" · ")}</dd>
            </div>
            <div className={s.limit}>
              <dt className="ah-label">Until</dt>
              <dd className={s.limitValue}>
                {dayMonth(ses.validUntil)} · {clock(ses.validUntil).slice(0, 5)} UTC
              </dd>
            </div>
            <div className={`${s.limit} ${s.limitWide}`}>
              <dt className="ah-label">Can never</dt>
              <dd className={s.limitValue}>{CANT.join(" · ")}</dd>
            </div>
          </dl>
          <p className={s.teach}>
            The watchdog is a second agent with one power: switching the underwriter off. The EntryPoint refuses any operation it signs outside
            this session. It submits its own operations, paid from the account&apos;s gas deposit.
          </p>
        </div>

        <div className={s.history}>
          <span className="ah-label">What it watches for</span>
          <ul className={s.actions}>
            {w.rules.map((r) => (
              <li key={r.rule} className={s.action}>
                <span className={s.actionText}>
                  <span className={s.actionLabel}>{r.description}</span>
                </span>
              </li>
            ))}
          </ul>
          <span className="ah-label">What it did</span>
          {w.actions.length === 0 ? (
            <p className={s.teach}>Nothing yet. It checks every 30 seconds and acts once per finding.</p>
          ) : (
            <ol className={s.actions}>
              {w.actions.slice(0, 4).map((a) => (
                <li key={a.key} className={s.action}>
                  <span className={s.actionText}>
                    <span className={s.actionLabel}>
                      {a.status === "failed" ? "Tried to revoke · refused" : a.kind === "drill" ? "Revoked the agent · drill" : "Revoked the agent"}
                    </span>
                    <span className={s.actionTime}>
                      {dayMonth(a.createdAt)} · {clock(a.createdAt)} · {a.reason}
                    </span>
                  </span>
                  {a.txHash && <TxRef hash={a.txHash} compact />}
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </section>
  );
}
