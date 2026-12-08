"use client";

import Link from "next/link";
import { useAccount } from "wagmi";
import { Chip, TierChip } from "@/components/ahead/Chip";
import { HealthBadge } from "@/components/merchant/HealthBadge";
import type { Advance, FeaturesBody } from "@/lib/agent";
import { back, bpsPercent, shortAddress, withUnit } from "@/lib/format";
import { KNOWN_MERCHANTS, MAX_WASH_BPS } from "@/lib/merchant";
import { useAdvance, useFeatures, useShops } from "@/lib/useAgent";
import s from "./Merchants.module.css";

/** Wash share above which the agent declines (the policy's 30%). */

interface Shop {
  address: string;
  name: string | null;
  category: string | null;
  demo: boolean;
}

/** What the agent makes of a shop right now, for its badge and tags. */
function standing(body: FeaturesBody | undefined, adv: Advance | null) {
  const wash = body ? body.features.washShareBps > MAX_WASH_BPS : false;
  const open = adv && (adv.status === "active" || adv.status === "delinquent") ? adv : null;
  const pct = open ? Number((BigInt(open.repaid) * 100n) / BigInt(open.owed)) : 0;
  return { wash, open, pct, tier: body?.tier ?? null };
}

/** The tier letter in its ink; a hatched block for a shop the agent would decline; dashed while it has no tier. */
function TierBadge({ tier, wash, big }: { tier: string | null; wash: boolean; big?: boolean }) {
  const cls = `${s.badge} ${big ? s.badgeBig : ""}`;
  if (wash) return <span className={`${cls} ${s.badgeDeclined}`} aria-label="Would decline" />;
  if (!tier) return <span className={`${cls} ${s.badgeNone}`} aria-label="No tier yet">·</span>;
  return (
    <span className={`${cls} ah-display`} data-tier={tier} aria-label={`Tier ${tier}`}>
      {tier}
    </span>
  );
}

function Tags({ shop, body, st, yours }: { shop: Shop; body: FeaturesBody | undefined; st: ReturnType<typeof standing>; yours?: boolean }) {
  return (
    <div className={s.tags}>
      {yours && <span className={s.yoursTag}>Your shop</span>}
      {!body ? (
        <Chip variant="pending">Reading</Chip>
      ) : st.wash ? (
        <Chip variant="blocked">Declined · wash trading</Chip>
      ) : st.tier ? (
        <TierChip tier={st.tier} />
      ) : (
        <Chip variant="owed">Building history</Chip>
      )}
      {st.open && <Chip>Advance open · {st.pct}% repaid</Chip>}
      {shop.category && <span className={s.tag}>{shop.category}</span>}
      <span className={s.tag}>{shop.demo ? "Demo shop" : "Community shop"}</span>
    </div>
  );
}

function Stats({ body }: { body: FeaturesBody | undefined }) {
  const f = body?.features;
  const wash = f ? f.washShareBps > MAX_WASH_BPS : false;
  return (
    <dl className={s.stats}>
      <div>
        <dt className="ah-label">Sales</dt>
        <dd>{f ? f.count30 : "…"}</dd>
      </div>
      <div>
        <dt className="ah-label">Volume</dt>
        <dd>{f ? back(BigInt(f.volume30), "headline") : "…"}</dd>
      </div>
      <div>
        <dt className="ah-label">Days</dt>
        <dd>{f ? f.activeDays30 : "…"}</dd>
      </div>
      <div>
        <dt className="ah-label">Wash</dt>
        <dd className={wash ? s.bad : undefined}>{f ? bpsPercent(f.washShareBps) : "…"}</dd>
      </div>
    </dl>
  );
}

/** The connected wallet's own shop: pinned first, outlined in ink, with its next actions. */
function YourShop({ shop }: { shop: Shop }) {
  const f = useFeatures(shop.address);
  const a = useAdvance(shop.address);
  const st = standing(f.data, a.data?.advance ?? null);
  const hasSales = (f.data?.features.count30 ?? 0) > 0;
  return (
    <section className={s.yours} aria-label="Your shop" data-tier={st.tier ?? undefined}>
      <div className={s.yoursHead}>
        <TierBadge tier={st.tier} wash={st.wash} big />
        <div className={s.rowName}>
          <h2 className={s.yoursName}>{shop.name ?? "Your shop"}</h2>
          <span className="ah-label ah-case">{shortAddress(shop.address)}</span>
          <Tags shop={shop} body={f.data} st={st} yours />
        </div>
      </div>
      <Stats body={f.data} />
      {st.open && (
        <div className={s.progress}>
          <span className={s.progressText}>
            Advance #{st.open.advanceId}: {back(BigInt(st.open.repaid), "ledger")} of {withUnit(back(BigInt(st.open.owed), "ledger"))} back through sales
          </span>
          <span className={s.bar} aria-hidden="true">
            <span className={s.barFill} style={{ width: `${st.pct}%` }} />
          </span>
        </div>
      )}
      <div className={s.actions}>
        <Link href={`/merchants/${shop.address}`} className={s.action}>
          Open your shop page <span className="ah-glyph">→</span>
        </Link>
        {!st.open && hasSales && (
          <Link href="/sell" className={s.action}>
            Ask the agent for an offer <span className="ah-glyph">→</span>
          </Link>
        )}
        {!hasSales && f.data && <span className={s.hint}>No sales yet. Every sale through the Ahead checkout builds the history an offer is sized from.</span>}
      </div>
    </section>
  );
}

/** One shop in the directory: badge, name and tags, the 30-day figures, a link through. */
function ShopRow({ shop }: { shop: Shop }) {
  const f = useFeatures(shop.address);
  const a = useAdvance(shop.address);
  const st = standing(f.data, a.data?.advance ?? null);
  return (
    <li>
      <Link href={`/merchants/${shop.address}`} className={s.row}>
        <TierBadge tier={st.tier} wash={st.wash} />
        <div className={s.rowName}>
          <span className={s.name}>
            {shop.name ?? "Unnamed shop"} <span className={`${s.addr} ah-mono`}>{shortAddress(shop.address)}</span>
          </span>
          <Tags shop={shop} body={f.data} st={st} />
        </div>
        <Stats body={f.data} />
        <span className={s.go} aria-hidden="true">
          →
        </span>
      </Link>
    </li>
  );
}

/**
 * /merchants: the shops on Ahead as the agent reads them now. The connected wallet's own shop is pinned first
 * with its actions; every other shop is a row with a tier badge in its ink (hatched if the agent would decline),
 * tags for standing, any open advance, category and demo status, and the 30-day figures behind the tier.
 */
export function MerchantsView() {
  const { address } = useAccount();
  const me = address?.toLowerCase();
  const dir = useShops();
  // The demo shops first, by their fixed names; then every shop that opened itself, newest first, by the name it
  // signed (or its short address until it names itself).
  const demo: Shop[] = KNOWN_MERCHANTS.map((m) => ({ ...m, demo: true }));
  const demoSet = new Set(demo.map((m) => m.address.toLowerCase()));
  const community: Shop[] = (dir.data?.merchants ?? [])
    .filter((m) => !demoSet.has(m.address))
    .map((m) => ({ address: m.address, name: m.name, category: m.category, demo: false }));
  const shops = [...demo, ...community];
  const mine = me ? (shops.find((x) => x.address.toLowerCase() === me) ?? { address: address!, name: null, category: null, demo: false }) : null;
  const others = shops.filter((x) => x.address.toLowerCase() !== me);

  return (
    <main className={s.page}>
      <header className={s.head}>
        <div className={s.headText}>
          <span className="ah-label">Shops</span>
          <h1 className={`${s.title} ah-display`}>Shops on Ahead</h1>
        </div>
        <HealthBadge />
      </header>
      <p className={s.lede}>
        Every shop selling through the Ahead checkout, as the underwriting agent reads it right now: its tier from the last 30 days of sales, how much of
        its volume is wash trading, and any advance it is repaying.
      </p>

      {mine && <YourShop shop={mine} />}

      <section className={s.list} aria-labelledby="all-shops">
        <div className={s.listHead}>
          <h2 id="all-shops" className={s.listTitle}>
            {mine ? "Other shops" : "All shops"}
          </h2>
          <span className="ah-label">
            {others.length} {others.length === 1 ? "shop" : "shops"} · figures over the last 30 days
          </span>
        </div>
        {others.length === 0 ? (
          <p className={s.hint}>No other shops yet.</p>
        ) : (
          <ul className={s.rows}>
            {others.map((m) => (
              <ShopRow key={m.address} shop={m} />
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
