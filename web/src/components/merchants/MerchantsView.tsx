"use client";

import Link from "next/link";
import { Chip, TierChip } from "@/components/ahead/Chip";
import { HealthBadge } from "@/components/merchant/HealthBadge";
import { back, bpsPercent, shortAddress, withUnit } from "@/lib/format";
import { KNOWN_MERCHANTS } from "@/lib/merchant";
import { useAdvance, useFeatures } from "@/lib/useAgent";
import s from "./Merchants.module.css";

/** Wash share above which the agent declines (the policy's 30%). */
const WASH_LIMIT_BPS = 3000;

function MerchantCard({ address, name }: { address: string; name: string }) {
  const f = useFeatures(address);
  const a = useAdvance(address);
  const body = f.data;
  const adv = a.data?.advance ?? null;
  const open = adv && (adv.status === "active" || adv.status === "delinquent");
  const wash = body ? body.features.washShareBps > WASH_LIMIT_BPS : false;
  const pct = adv ? Number((BigInt(adv.repaid) * 100n) / BigInt(adv.owed)) : 0;

  return (
    <Link href={`/merchants/${address}`} className={s.card} data-tier={body?.tier ?? undefined}>
      <div className={s.cardHead}>
        <div className={s.cardName}>
          <h2 className={s.name}>{name}</h2>
          <span className="ah-label ah-case">{shortAddress(address)}</span>
        </div>
        {!body ? (
          <Chip variant="pending">Reading</Chip>
        ) : wash ? (
          <Chip variant="blocked">Would decline</Chip>
        ) : body.tier ? (
          <TierChip tier={body.tier} />
        ) : (
          <Chip variant="owed">No tier yet</Chip>
        )}
      </div>

      <dl className={s.stats}>
        <div>
          <dt className="ah-label">Sales · 30d</dt>
          <dd>{body ? body.features.count30 : "…"}</dd>
        </div>
        <div>
          <dt className="ah-label">Active days</dt>
          <dd>{body ? body.features.activeDays30 : "…"}</dd>
        </div>
        <div>
          <dt className="ah-label">Volume</dt>
          <dd>{body ? back(BigInt(body.features.volume30), "headline") : "…"}</dd>
        </div>
        <div>
          <dt className="ah-label">Wash share</dt>
          <dd className={wash ? s.bad : undefined}>{body ? bpsPercent(body.features.washShareBps) : "…"}</dd>
        </div>
      </dl>

      <div className={s.advance}>
        {open ? (
          <>
            <span className={s.advanceText}>
              Advance #{adv.advanceId} · {back(BigInt(adv.repaid), "ledger")} of {withUnit(back(BigInt(adv.owed), "ledger"))} repaid
            </span>
            <span className={s.bar} aria-hidden="true">
              <span className={s.barFill} style={{ width: `${pct}%` }} />
            </span>
            <span className="ah-label">{pct}%</span>
          </>
        ) : adv?.status === "repaid" ? (
          <span className={s.advanceText}>Advance #{adv.advanceId} repaid in full</span>
        ) : (
          <span className={s.advanceText}>
            {wash ? "Sales paid by wallets the shop funded itself. The agent won't advance against them." : "No advance open."}
          </span>
        )}
      </div>

      <span className={s.open}>
        Open shop page <span className="ah-glyph">→</span>
      </span>
    </Link>
  );
}

/**
 * /merchants: every shop the app knows, with the agent's live read of each: tier (in its ink) or a decline, the
 * 30-day figures the tier comes from, and any open advance with how much has come back.
 */
export function MerchantsView() {
  return (
    <main className={s.page}>
      <header className={s.head}>
        <div className={s.headText}>
          <span className="ah-label">Merchants</span>
          <h1 className={`${s.title} ah-display`}>Shops on Ahead</h1>
        </div>
        <HealthBadge />
      </header>
      <p className={s.lede}>
        Every shop selling through the Ahead checkout, as the underwriting agent reads it right now: its tier from the last 30 days of sales, how much of
        its volume is wash trading, and any advance it is repaying.
      </p>
      {KNOWN_MERCHANTS.length === 0 ? (
        <p className={s.lede}>No shops configured. Set NEXT_PUBLIC_MERCHANT_GOOD and NEXT_PUBLIC_MERCHANT_WASH.</p>
      ) : (
        <div className={s.grid}>
          {KNOWN_MERCHANTS.map((m) => (
            <MerchantCard key={m.address} {...m} />
          ))}
        </div>
      )}
    </main>
  );
}
