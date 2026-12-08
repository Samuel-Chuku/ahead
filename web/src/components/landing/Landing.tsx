"use client";

import { aheadDeployments } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import btn from "@/components/ahead/Button.module.css";
import { Chip, TierChip } from "@/components/ahead/Chip";
import { ExternalGlyph } from "@/components/ahead/glyphs";
import { TxRef } from "@/components/ahead/TxRef";
import { DecisionCard } from "@/components/agent/DecisionCard";
import { agent, type Decision, type FeaturesBody } from "@/lib/agent";
import { back, blockNumber, bpsPercent, shortAddress, shortOrder, withUnit } from "@/lib/format";
import { examplePlan, hasRealAdvance, realPlan, SOURCES, type ReplayPlan } from "@/lib/landing";
import { declineCopy, DEMO_MERCHANT, merchantName, ticketFromAdvance } from "@/lib/merchant";
import { useDecisions, useFeatures, useHealth, usePoolLedger } from "@/lib/useAgent";
import { HeroReplay } from "./HeroReplay";
import s from "./Landing.module.css";

const WASH_MERCHANT = process.env.NEXT_PUBLIC_MERCHANT_WASH?.trim() || null;
const EXPLORER = "https://explorer-test.qday.info";
const REPO = process.env.NEXT_PUBLIC_REPO_URL?.trim() || null;
/** The demo video. Unset until it is published: the link appears once NEXT_PUBLIC_DEMO_VIDEO_URL is set. */
const VIDEO = process.env.NEXT_PUBLIC_DEMO_VIDEO_URL?.trim() || null;
const AEVUM = aheadDeployments.aevum;

/** A footnote marker that jumps to its source at the foot of the page. */
function Cite({ n }: { n: number }) {
  return (
    <a className={s.cite} href={`#source-${n}`} aria-label={`Source ${n}`}>
      [{n}]
    </a>
  );
}

/** Sources shown before "Show all". */
const SOURCES_SHOWN = 3;

/**
 * The sources, folded: the first three, then "Show all". A citation further up ([5]) links to #source-5, so
 * arriving at a hidden one opens the list first and then scrolls to it.
 */
function SourceList() {
  const [all, setAll] = useState(false);
  useEffect(() => {
    const open = () => {
      const m = /^#source-(\d+)$/.exec(window.location.hash);
      if (!m || Number(m[1]) <= SOURCES_SHOWN) return;
      setAll(true);
      requestAnimationFrame(() => document.getElementById(`source-${m[1]}`)?.scrollIntoView({ block: "center" }));
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);
  const shown = all ? SOURCES : SOURCES.slice(0, SOURCES_SHOWN);
  return (
    <>
      <ol className={s.sources}>
        {shown.map((src) => (
          <li key={src.n} id={`source-${src.n}`} className={s.source}>
            <span className={s.sourceN}>[{src.n}]</span>
            <div className={s.sourceBody}>
              <p>{src.claim}</p>
              <a href={src.url} target="_blank" rel="noreferrer" className={s.sourceLink}>
                {src.publisher} · {src.title} · {src.date}
                <ExternalGlyph />
                <span className="ah-sr">(opens in a new tab)</span>
              </a>
            </div>
          </li>
        ))}
      </ol>
      {SOURCES.length > SOURCES_SHOWN && (
        <button type="button" className={s.textAction} aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? `Show the first ${SOURCES_SHOWN}` : `Show all ${SOURCES.length} sources`}
        </button>
      )}
    </>
  );
}

function SectionHead({ index, title, lede }: { index: string; title: string; lede?: ReactNode }) {
  return (
    <header className={s.sectionHead}>
      <span className={s.index}>{index}</span>
      <h2 className={s.h2}>{title}</h2>
      {lede && <p className={s.lede}>{lede}</p>}
    </header>
  );
}

/**
 * The replay's plan, read once. Sales are fetched without polling, so a new sale never restarts a replay that is
 * already playing; the agent's history is the same either way within a visit.
 */
function useReplayPlan(merchant: string | null, features: FeaturesBody | undefined): { plan: ReplayPlan | null; loading: boolean } {
  const sales = useQuery({
    queryKey: ["landing", "sales", merchant],
    queryFn: () => agent.sales(merchant!, 100),
    enabled: Boolean(merchant),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const advance = useQuery({
    queryKey: ["landing", "advance", merchant],
    queryFn: () => agent.advance(merchant!),
    enabled: Boolean(merchant),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const decisions = useDecisions();

  const plan = useMemo(() => {
    if (!merchant) return null;
    const a = advance.data?.advance;
    if (hasRealAdvance(a)) {
      const d = decisions.data?.decisions.find((x) => x.offerHash?.toLowerCase() === a.offerHash.toLowerCase());
      return realPlan(ticketFromAdvance(merchant, a, d));
    }
    const tier = features?.tier;
    const row = tier ? features?.tiers.find((t) => t.tier === tier) : undefined;
    if (!sales.data || !tier || !row) return null;
    return examplePlan(merchant, sales.data.sales, tier, row);
  }, [merchant, advance.data, decisions.data, features, sales.data]);

  return { plan, loading: sales.isPending || advance.isPending };
}

export function Landing() {
  const good = DEMO_MERCHANT;
  const goodName = good ? (merchantName(good) ?? shortAddress(good)) : "the demo shop";
  const washName = WASH_MERCHANT ? (merchantName(WASH_MERCHANT) ?? shortAddress(WASH_MERCHANT)) : "the second shop";

  const goodF = useFeatures(good);
  const washF = useFeatures(WASH_MERCHANT);
  const pool = usePoolLedger();
  const health = useHealth();
  const decisions = useDecisions();
  const { plan, loading } = useReplayPlan(good, goodF.data);

  // The latest real sale, for the split worked through in section 02.
  const latestSale = useQuery({
    queryKey: ["landing", "latest", good],
    queryFn: () => agent.sales(good!, 1),
    enabled: Boolean(good),
    staleTime: 60_000,
  });
  const sale = latestSale.data?.sales[0];
  const holdbackBps = plan?.base.holdbackBps ?? 1500;

  const totals = pool.data?.totals;
  const inPool = totals ? BigInt(totals.deposited) - BigInt(totals.withdrawn) - BigInt(totals.advanced) + BigInt(totals.repaid) : null;

  // The two most recent decisions, one offer and one decline, once the agent has made any.
  const ds = decisions.data?.decisions ?? [];
  const shown: Decision[] = [ds.find((d) => d.decision === "offer"), ds.find((d) => d.decision === "decline")].filter((d): d is Decision => Boolean(d));

  return (
    <main className={s.page}>
      {/* ---------------------------------------------------------------- hero */}
      <section className={s.hero} aria-labelledby="hero-title">
        <div className={s.heroText}>
          <span className="ah-label">Working capital · Aevum testnet</span>
          <h1 id="hero-title" className={`${s.h1} ah-display`}>
            Get paid ahead. Pay it back as you sell.
          </h1>
          <p className={s.sub}>
            Working capital for merchants who sell in stablecoins. Ahead advances against your sales history and collects a small
            share of each sale until it&apos;s repaid. No collateral, no schedule, no late fees.
          </p>
          <div className={s.ctas}>
            <Link href="/shop" className={`${btn.button} ${s.cta}`}>
              <span className={btn.stub} aria-hidden="true">
                <span className="ah-glyph">→</span>
              </span>
              <span className={btn.label}>Open the demo store</span>
            </Link>
            <Link href="/agent" className={`${btn.button} ${btn.outline} ${s.cta}`}>
              <span className={btn.label}>See the agent&apos;s decisions</span>
            </Link>
            {VIDEO && (
              <a href={VIDEO} target="_blank" rel="noreferrer" className={s.watch}>
                Watch the demo
                <ExternalGlyph />
                <span className="ah-sr">(opens in a new tab)</span>
              </a>
            )}
          </div>

          <dl className={s.live}>
            <div>
              <dt className="ah-label">Sales indexed</dt>
              <dd className={s.liveValue}>{goodF.data ? goodF.data.features.count30 : "…"}</dd>
            </div>
            <div>
              <dt className="ah-label">In the pool</dt>
              <dd className={s.liveValue}>{inPool !== null ? withUnit(back(inPool, "headline")) : "…"}</dd>
            </div>
            <div>
              <dt className="ah-label">Index</dt>
              <dd className={s.liveValue}>
                {health.data ? (health.data.status === "ok" ? `Live · lag ${health.data.lag ?? 0}` : health.data.status.replace("_", " ")) : "…"}
              </dd>
            </div>
          </dl>
          <p className={s.liveNote}>
            Read live from Aevum through the Ahead agent
            {health.data?.safeHead ? ` · block ${blockNumber(health.data.safeHead)}` : ""}.
          </p>
        </div>

        <div className={s.heroTicket}>
          {plan ? (
            <HeroReplay plan={plan} merchantName={goodName} />
          ) : (
            <div className={s.placeholder}>
              <span className="ah-label">
                {loading ? `Reading Aevum${health.data?.safeHead ? ` · block ${blockNumber(health.data.safeHead)}` : ""}` : "Replay unavailable"}
              </span>
              {!loading && (
                <p className={s.placeholderText}>
                  Can&apos;t reach the Ahead agent right now, so the replay of {goodName}&apos;s sales can&apos;t load. The store and
                  the agent log still work.
                </p>
              )}
            </div>
          )}
        </div>
      </section>

      <p className={s.builtOn}>
        <span className="ah-label">Built on</span>
        <span>QDay Aevum testnet</span>
        <span aria-hidden="true">·</span>
        <span>tUSD8, gasless with EIP-3009</span>
        <span aria-hidden="true">·</span>
        <span>EIP-712 signed offers</span>
        <span aria-hidden="true">·</span>
        <span>Foundry</span>
        <span aria-hidden="true">·</span>
        <span>viem</span>
        <span aria-hidden="true">·</span>
        <span>NEAR AI Cloud</span>
      </p>

      {/* ---------------------------------------------------------------- 01 the gap */}
      <section className={s.section} aria-labelledby="gap">
        <SectionHead
          index="01"
          title="Small shops run on savings, not credit"
          lede="Most of the world's small businesses can't borrow against what they sell. The numbers below are from the sources listed at the foot of this page."
        />
        <div className={s.gapGrid}>
          <div className={s.slab}>
            <span className={s.slabLabel}>MSME finance gap · 114 emerging economies · 2023</span>
            <span className={`${s.slabNum} ah-display`}>$4.0 trillion</span>
            <p className={s.slabText}>
              What small firms need and can&apos;t get from formal lenders: about 11% of those economies&apos; GDP, with 38% of demand
              unmet. <Cite n={1} />
            </p>
            <div className={s.slabPerf} aria-hidden="true" />
            <p className={s.slabFoot}>
              Sub-Saharan Africa has the lowest private credit of any region, 23% of GDP. <Cite n={1} />
            </p>
          </div>

          <div className={s.facts}>
            <Fact num="41.5 million" label="Small businesses in Nigeria">
              Nigeria&apos;s micro, small and medium enterprises produce 49.78% of its GDP. <Cite n={2} />
            </Fact>
            <Fact num="68.3%" label="Started on personal savings">
              The main source of capital for Nigerian SMEs. Bank credit made up 21.6%. <Cite n={2} />
            </Fact>
            <Fact num="32.62%" label="Average maximum lending rate">
              Nigerian banks, September 2026, with the central bank&apos;s policy rate at 23%. Loans also ask for collateral a market
              stall doesn&apos;t have. <Cite n={3} /> <Cite n={4} />
            </Fact>
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------------- 02 proven model */}
      <section className={s.section} aria-labelledby="proven">
        <SectionHead
          index="02"
          title="Sales-based repayment already works. Just not here."
          lede="Payment processors lend against the sales they already see, and collect as a share of each one. Ahead does the same on an open chain, where the sales history belongs to the merchant, not the processor."
        />
        <div className={s.three}>
          <Fact num="$5.1 billion+" label="Shopify Capital since 2016">
            Advanced to merchants through Shopify Capital alone. <Cite n={5} />
          </Fact>
          <Fact num="% of sales" label="How Stripe Capital collects">
            A fixed percentage of each day&apos;s sales until the balance is paid, for one flat fee. <Cite n={6} />
          </Fact>
          <Fact num="$38.1 billion" label="Nigeria's crypto economy">
            July 2025 to June 2026. Sub-Saharan Africa&apos;s grew 13.4% to $101 billion. The rails are already in use. <Cite n={7} />
          </Fact>
        </div>
      </section>

      {/* ---------------------------------------------------------------- 03 how a sale splits */}
      <section className={s.section} aria-labelledby="split">
        <SectionHead index="03" title="How a sale splits" />
        <div className={s.splitGrid}>
          <div className={s.receipt}>
            <div className={s.store}>
              <span className={s.storeName}>{goodName}</span>
              {good && <span className="ah-mono">{shortAddress(good)}</span>}
            </div>
            {sale ? (
              <>
                <div className={s.itemRow}>
                  <span>Sale · order {shortOrder(sale.orderId)}</span>
                  <span className="ah-mono">{withUnit(back(BigInt(sale.amount), "ledger"))}</span>
                </div>
                <div className={s.perf} aria-hidden="true" />
                <div className={s.total}>
                  <span className="ah-label">Total</span>
                  <span className={`${s.totalNum} ah-display`}>{withUnit(back(BigInt(sale.amount), "ledger"))}</span>
                </div>
                <SplitExample amount={BigInt(sale.amount)} holdbackBps={holdbackBps} />
                <div className={s.receiptFoot}>
                  <Chip>Paid</Chip>
                  <TxRef hash={sale.txHash}>Block {blockNumber(sale.blockNumber)}</TxRef>
                </div>
              </>
            ) : (
              <p className={s.muted}>{latestSale.isPending ? "Reading the latest sale from Aevum…" : "No sale to show yet."}</p>
            )}
          </div>

          <ol className={s.steps}>
            <li>
              <span className={s.stepNum}>1</span>
              <div>
                <h3 className={s.h3}>The buyer signs, nothing more</h3>
                <p>
                  The buyer signs one tUSD8 authorization. Ahead&apos;s relayer submits it and pays the gas, so a buyer needs no gas
                  token and the shop needs no card terminal.
                </p>
              </div>
            </li>
            <li>
              <span className={s.stepNum}>2</span>
              <div>
                <h3 className={s.h3}>The checkout splits it in the same transaction</h3>
                <p>
                  With no advance open, 100% goes to the shop. With one open, the holdback ({bpsPercent(holdbackBps)} at tier{" "}
                  {plan?.base.tier ?? "B"}) goes straight to the pool. Changing the payout wallet doesn&apos;t dodge it: the split
                  happens inside the checkout.
                </p>
              </div>
            </li>
            <li>
              <span className={s.stepNum}>3</span>
              <div>
                <h3 className={s.h3}>No schedule, no collections</h3>
                <p>
                  A slow week repays less; a busy one repays more. The fee is flat and fixed when the offer is signed. Once the total is
                  repaid, the shop keeps every sale again.
                </p>
              </div>
            </li>
          </ol>
        </div>
      </section>

      {/* ---------------------------------------------------------------- 04 the agent */}
      <section className={s.section} aria-labelledby="agent">
        <SectionHead
          index="04"
          title="The agent shows its work, and what it refuses"
          lede="An underwriting agent reads each shop's sales from the chain and applies a fixed policy. A language model only explains the decision; it can't change a number. Every decision is public."
        />
        {shown.length > 0 ? (
          <div className={s.two}>
            {shown.map((d) => (
              <DecisionCard key={d.id} d={d} />
            ))}
          </div>
        ) : (
          <div className={s.two}>
            <Scorecard name={goodName} address={good} body={goodF.data} />
            <Scorecard name={washName} address={WASH_MERCHANT} body={washF.data} />
          </div>
        )}
        <p className={s.note}>
          {shown.length > 0
            ? "The latest offer and the latest decline, from the agent's public log."
            : "Scored live by the agent from each shop's indexed sales. Both shops sell through the same checkout; only one sells to buyers it doesn't fund itself."}{" "}
          <Link href="/agent">The full decision log</Link>
        </p>
      </section>

      {/* ---------------------------------------------------------------- 05 limits */}
      <section className={s.section} aria-labelledby="limits">
        <SectionHead
          index="05"
          title="The agent can sign offers. It can't move money."
          lede="The pool contract checks every offer the agent signs before any money moves. A stolen agent key can do bounded damage at most, and the owner switches it off in one transaction."
        />
        <ul className={s.limits}>
          <Limit what="Per shop" value="1.50 tUSD8 at most" />
          <Limit what="All advances outstanding" value="2.50 tUSD8 at most" />
          <Limit what="New advances per day" value="2.00 tUSD8 at most" />
          <Limit what="Fee · holdback · term" value="3 to 12% · 5 to 25% · 7 to 90 days" />
          <Limit what="An offer lives" value="1 hour, used once" />
          <Limit what="The agent's permission" value="14 days, revocable at once" />
        </ul>
        <p className={s.note}>
          Limits sized for a testnet budget. 108 contract tests, including invariants over random sequences, and a Slither pass. Tests
          and static analysis are not an audit.
        </p>
      </section>

      {/* ---------------------------------------------------------------- sources */}
      <section className={s.section} aria-labelledby="sources">
        <SectionHead index="06" title="Sources" lede="Each figure above was checked against its source on 8 December 2026." />
        <SourceList />
      </section>

      {/* ---------------------------------------------------------------- footer */}
      <footer className={s.footer}>
        <div className={s.contracts}>
          {AEVUM &&
            [
              ["AheadPool", AEVUM.pool],
              ["AheadCheckout", AEVUM.checkout],
              ["tUSD8", AEVUM.token],
            ].map(([name, addr]) => (
              <a key={name} className={s.contractRow} href={`${EXPLORER}/address/${addr}`} target="_blank" rel="noreferrer">
                <span className="ah-label">{name}</span>
                <span className="ah-mono">{addr}</span>
                <ExternalGlyph />
              </a>
            ))}
        </div>
        <p className={s.footLine}>
          <span>Built on Aevum testnet</span>
          <span aria-hidden="true">·</span>
          <span>Testnet only, not audited</span>
          {VIDEO && (
            <>
              <span aria-hidden="true">·</span>
              <a href={VIDEO} target="_blank" rel="noreferrer">
                Demo video
              </a>
            </>
          )}
          {REPO && (
            <>
              <span aria-hidden="true">·</span>
              <a href={REPO} target="_blank" rel="noreferrer">
                Source
              </a>
            </>
          )}
        </p>
      </footer>
    </main>
  );
}

function Fact({ num, label, children }: { num: string; label: string; children: ReactNode }) {
  return (
    <div className={s.fact}>
      <span className="ah-label">{label}</span>
      <span className={`${s.factNum} ah-display`}>{num}</span>
      <p className={s.factText}>{children}</p>
    </div>
  );
}

function Limit({ what, value }: { what: string; value: string }) {
  return (
    <li className={s.limit}>
      <span>{what}</span>
      <span className={`${s.limitValue} ah-mono`}>{value}</span>
    </li>
  );
}

/**
 * The sale's split, worked through. No advance is open, so the holdback is drawn in the owed state (dashed, no fill):
 * this is what the sale would send back, not money that came back.
 */
function SplitExample({ amount, holdbackBps }: { amount: bigint; holdbackBps: number }) {
  const hb = (amount * BigInt(holdbackBps)) / 10_000n;
  const toShop = amount - hb;
  const [open, setOpen] = useState(true);
  return (
    <div className={s.split}>
      <div className={s.splitToggle} role="group" aria-label="Show the split">
        <button type="button" aria-pressed={!open} className={!open ? s.toggleOn : s.toggleOff} onClick={() => setOpen(false)}>
          No advance
        </button>
        <button type="button" aria-pressed={open} className={open ? s.toggleOn : s.toggleOff} onClick={() => setOpen(true)}>
          Advance open
        </button>
      </div>
      <div className={s.splitBar} aria-hidden="true">
        <span className={s.splitShop} style={{ flexGrow: open ? 10_000 - holdbackBps : 10_000 }} />
        <span className={s.splitBack} style={{ flexGrow: open ? holdbackBps : 0 }} />
      </div>
      <p className={`${s.splitText} ah-mono`}>
        {open
          ? `${back(toShop, "ledger")} to the shop · ${back(hb, "ledger")} back to the pool`
          : `${back(amount, "ledger")} to the shop · nothing held back`}
      </p>
    </div>
  );
}

/** A shop as the agent scores it now, with what the policy decides from it. Used until the log has decisions. */
function Scorecard({ name, address, body }: { name: string; address: string | null; body: FeaturesBody | undefined }) {
  if (!address) return null;
  const f = body?.features;
  const wash = f ? f.washShareBps > 3000 : false;
  const verdict = !f ? null : wash ? "wash_share" : body?.tier ? null : "insufficient_history";
  return (
    <article className={s.score}>
      <header className={s.scoreHead}>
        <div>
          <Link href={`/merchants/${address}`} className={s.scoreName}>
            {name}
          </Link>
          <span className="ah-mono">{shortAddress(address)}</span>
        </div>
        {f && (verdict ? <Chip variant="blocked">Would decline</Chip> : <TierChip tier={body!.tier!}>Offer · tier {body!.tier}</TierChip>)}
      </header>
      {f ? (
        <>
          <dl className={s.scoreGrid}>
            <Stat label="30d volume" value={withUnit(back(BigInt(f.volume30), "headline"))} />
            <Stat label="Sales" value={String(f.count30)} />
            <Stat label="Active days" value={String(f.activeDays30)} />
            <Stat label="Buyers" value={String(f.payers30)} />
            <Stat label="Top buyer" value={bpsPercent(f.topPayerShareBps)} />
            <Stat label="Wash share" value={bpsPercent(f.washShareBps)} flag={wash} />
          </dl>
          <p className={s.scoreText}>
            {verdict
              ? declineCopy(verdict, f)
              : `Every buyer is independent of the shop. ${f.count30} sales over ${f.activeDays30} days reach tier ${body!.tier}.`}
          </p>
        </>
      ) : (
        <p className={s.muted}>Reading this shop&apos;s sales from the agent…</p>
      )}
    </article>
  );
}

function Stat({ label, value, flag }: { label: string; value: string; flag?: boolean }) {
  return (
    <div className={s.stat}>
      <dt className="ah-label">{label}</dt>
      <dd className={`${s.statValue} ah-mono`}>
        {value}
        {flag && <Chip variant="blocked">Over 30%</Chip>}
      </dd>
    </div>
  );
}
