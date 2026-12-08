"use client";

/**
 * /simulator: every Ahead rule on a chain of its own, in this tab. The contracts are the real bytecode, the
 * underwriting is the agent's own code; the clock, buyers and keys are simulated and seeded. Nothing here is lime:
 * no money comes back through a real sale on Aevum in a simulation.
 */
import { useState } from "react";
import { Button } from "@/components/ahead/Button";
import { Chip, DeclinedChip, TierChip } from "@/components/ahead/Chip";
import slab from "@/components/lend/Lend.module.css";
import { Panel } from "@/components/merchant/Region";
import { back, backVisible, bpsPercent, clock, countdown, exact, owed, weekdayDayMonth, withUnit } from "@/lib/format";
import type { Action, SimEvent } from "@/sim/engine";
import { SCENARIOS, scenarioById, type Group } from "@/sim/scenarios";
import type { SimView } from "@/sim/view";
import { possessive, SHOP_KEYS, SHOPS, SIM_START, type ShopKey } from "@/sim/world";
import s from "./Simulator.module.css";
import { useSim } from "./useSim";

const GROUPS: Group[] = ["Happy path", "The agent says no", "Pool limits", "Attacks", "Authority", "Time", "Long run"];
const STATUS = ["No advance", "Active", "Repaid", "Delinquent", "Written off"];
const LAYER = { contract: "Contract", agent: "Agent code", world: "Simulated" } as const;
const u = (x: number) => BigInt(Math.round(x * 1_000_000));

export function SimulatorPage() {
  const sim = useSim();
  const v = sim.view;
  const sc = v ? scenarioById(v.scenarioId) : undefined;

  return (
    <main className={s.page}>
      <header className={s.head}>
        <div className={s.headText}>
          <span className="ah-label">Simulator</span>
          <h1 className={`${s.title} ah-display`}>Every rule, on a chain of its own</h1>
          <p className={s.lede}>
            Pick a scenario and step through it. Each one runs Ahead&apos;s real contracts and the agent&apos;s real underwriting code on a throwaway chain in
            this tab. No wallet, no tokens, nothing touches Aevum. Then act yourself: as a shop, the owner, or an attacker.
          </p>
        </div>
        <Legend />
      </header>

      <label className={s.scenarioSelect}>
        <span className="ah-label">Scenario</span>
        <select value={v?.scenarioId ?? ""} disabled={!!sim.busy} onChange={(e) => sim.open(e.target.value)}>
          {GROUPS.map((g) => (
            <optgroup key={g} label={g}>
              {SCENARIOS.filter((x) => x.group === g).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.title}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>

      <div className={s.layout}>
        <nav className={s.scenarios} aria-label="Scenarios">
          {GROUPS.map((g) => (
            <div key={g} className={s.group}>
              <span className="ah-label">{g}</span>
              {SCENARIOS.filter((x) => x.group === g).map((x) => (
                <button
                  key={x.id}
                  type="button"
                  className={s.scenario}
                  aria-current={v?.scenarioId === x.id && !sim.saved?.forkedAt ? "true" : undefined}
                  disabled={!!sim.busy}
                  onClick={() => sim.open(x.id)}
                >
                  {x.title}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <section className={s.session} aria-busy={!!sim.busy}>
          {!v || !sc ? (
            <Panel>
              <p className={s.building}>{sim.error ?? `${sim.busy ?? "Loading"}…`}</p>
            </Panel>
          ) : (
            <>
              <SessionHead v={v} sim={sim} proves={sc.proves} group={sc.group} title={sc.title} />
              <Timeline v={v} sim={sim} />
              <ActDock v={v} busy={!!sim.busy} act={(a) => sim.act(a)} />
            </>
          )}
        </section>

        <aside className={s.state} aria-label="Live state">
          {v && <StatePanels v={v} />}
        </aside>
      </div>
    </main>
  );
}

// ------------------------------------------------------------------------------------------------ header

function Legend() {
  return (
    <dl className={s.legend}>
      <div>
        <dt className="ah-label">Contract</dt>
        <dd>Real. AheadPool and AheadCheckout bytecode, the same build deployed on Aevum.</dd>
      </div>
      <div>
        <dt className="ah-label">Agent code</dt>
        <dd>Real. The agent&apos;s decide(), feature maths and offer signing, imported as they are.</dd>
      </div>
      <div>
        <dt className="ah-label">Simulated</dt>
        <dd>The chain, the clock, buyers, keys and the token (a tUSD8 stand-in). Seeded, so every run repeats exactly.</dd>
      </div>
    </dl>
  );
}

type Sim = ReturnType<typeof useSim>;

function SessionHead({ v, sim, proves, group, title }: { v: SimView; sim: Sim; proves: string; group: string; title: string }) {
  const [seed, setSeed] = useState(String(v.seed));
  const done = v.ran >= v.total;
  const day = Math.floor((v.snapshot.time - Number(SIM_START)) / 86_400);
  return (
    <Panel>
      <div className={s.sessionHead}>
        <span className="ah-label">
          {group}
          {sim.saved?.forkedAt !== undefined ? ` · fork after step ${sim.saved.forkedAt + 1}` : ""}
        </span>
        <h2 className={s.sessionTitle}>{title}</h2>
        <p className={s.proves}>{proves}</p>
      </div>
      <div className={s.meta}>
        <span>
          <span className="ah-label">Sim time</span> {weekdayDayMonth(v.snapshot.time)} {clock(v.snapshot.time).slice(0, 5)} · day {day}
        </span>
        <span>
          <span className="ah-label">Step</span> {v.ran} of {v.total}
        </span>
        <label className={s.seed}>
          <span className="ah-label">Seed</span>
          <input value={seed} inputMode="numeric" onChange={(e) => setSeed(e.target.value.replace(/\D/g, "").slice(0, 9))} aria-label="Seed" />
        </label>
      </div>
      <div className={s.controls}>
        <Button size="small" disabled={!!sim.busy || done || v.halted} onClick={() => sim.step()} glyph="→">
          Step
        </Button>
        <Button size="small" kind="outline" disabled={!!sim.busy || done || v.halted} onClick={() => sim.runAll()}>
          Run to the end
        </Button>
        <Button size="small" kind="outline" disabled={!!sim.busy} onClick={() => sim.reseed(Number(seed) || 1)}>
          {Number(seed) === v.seed ? "Reset" : `Run seed ${seed}`}
        </Button>
        <Button
          size="small"
          kind="outline"
          disabled={!!sim.busy}
          onClick={() => {
            const json = sim.exportJson();
            if (!json) return;
            const a = document.createElement("a");
            a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
            a.download = `${v.id}.json`;
            a.click();
            URL.revokeObjectURL(a.href);
          }}
        >
          Export log
        </Button>
        {sim.busy && <span className={s.busy}>{sim.busy}…</span>}
        {sim.error && <span className={s.err}>{sim.error}</span>}
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------- timeline

function Timeline({ v, sim }: { v: SimView; sim: Sim }) {
  const [open, setOpen] = useState<number | null>(null);
  const next = sim.saved?.actions[v.ran];
  const shown = v.events.filter((e) => e.action >= 0);
  const setup = v.events.filter((e) => e.action < 0);
  return (
    <Panel title="Timeline" right={<>{shown.length} events</>}>
      <p className={s.setupLine}>
        <span className="ah-label">Setup</span> {setup.map((e) => e.title).join(" · ")}
      </p>
      <ol className={s.events}>
        {shown.map((e, i) => (
          <EventRow
            key={e.seq}
            e={e}
            newDay={i === 0 || dayOf(shown[i - 1]!.at) !== dayOf(e.at)}
            open={open === e.seq}
            onToggle={() => setOpen(open === e.seq ? null : e.seq)}
            onFork={() => sim.fork(e.action)}
            busy={!!sim.busy}
          />
        ))}
      </ol>
      {v.halted && v.violations.length > 0 && (
        <p className={s.halt} role="alert">
          Stopped: an invariant broke. {v.violations[0]!.detail}
        </p>
      )}
      {next && !v.halted ? (
        <div className={s.next}>
          <span className="ah-label">Next</span>
          <span>{next.note ?? describe(next)}</span>
          {next.expect && <span className={s.expectNote}>expects {next.expect}</span>}
        </div>
      ) : (
        !v.halted && <p className={s.endNote}>The scenario has run. The verdict panel has the result; keep acting to try anything else.</p>
      )}
    </Panel>
  );
}

const dayOf = (t: number) => Math.floor(t / 86_400);

function EventRow({ e, newDay, open, onToggle, onFork, busy }: { e: SimEvent; newDay: boolean; open: boolean; onToggle: () => void; onFork: () => void; busy: boolean }) {
  const kind = e.result.code.startsWith("decline") ? "decline" : e.result.code.startsWith("offer") ? "offer" : e.result.ok ? "ok" : "blocked";
  const tier = kind === "offer" ? e.result.code.split(":")[1] : undefined;
  return (
    <li className={s.event} data-kind={kind} data-tier={tier} data-open={open || undefined}>
      {newDay && <span className={`${s.eventDay} ah-label`}>{weekdayDayMonth(e.at)}</span>}
      <button type="button" className={s.eventBar} aria-expanded={open} onClick={onToggle}>
        <span className={s.eventTime}>{clock(e.at).slice(0, 5)}</span>
        <span className={s.eventTitle}>
          <span className={s.eventActor}>{e.actor}</span>
          {e.title}
        </span>
        <span className={s.eventCode}>
          <CodeChip code={e.result.code} ok={e.result.ok} />
        </span>
        <span className={s.eventExpect}>
          {e.expected ? (
            <span className={e.expected.met ? s.met : s.missed} title={`Scenario expects ${e.expected.code}`}>
              {e.expected.met ? "✓" : "×"}
            </span>
          ) : null}
        </span>
      </button>
      {open && (
        <div className={s.eventBody}>
          <p>{e.result.reason}</p>
          {e.detail && e.detail !== e.result.reason && <p className={s.eventDetail}>{e.detail}</p>}
          <dl className={s.eventFacts}>
            <div>
              <dt className="ah-label">Decided by</dt>
              <dd>{LAYER[e.layer]}</dd>
            </div>
            {e.result.check && (
              <div>
                <dt className="ah-label">Rule</dt>
                <dd>{e.result.check}</dd>
              </div>
            )}
            {e.expected && (
              <div>
                <dt className="ah-label">Scenario expects</dt>
                <dd>
                  {e.expected.code} {e.expected.met ? "· met" : "· not met"}
                </dd>
              </div>
            )}
          </dl>
          <Button size="small" kind="outline" disabled={busy} onClick={onFork}>
            Fork from here
          </Button>
        </div>
      )}
    </li>
  );
}

function CodeChip({ code, ok }: { code: string; ok: boolean }) {
  if (code.startsWith("offer:")) return <TierChip tier={code.slice(6)}>Offer · {code.slice(6)}</TierChip>;
  if (code.startsWith("decline:")) return <DeclinedChip>{code.slice(8).replace(/_/g, " ")}</DeclinedChip>;
  if (!ok) return <Chip variant="blocked">{code}</Chip>;
  return <Chip>{code}</Chip>;
}

// ----------------------------------------------------------------------------------------------- act dock

type Who = "shop" | "clock" | "owner" | "attacker" | "lenders";

function ActDock({ v, busy, act }: { v: SimView; busy: boolean; act: (a: Action) => void }) {
  const [who, setWho] = useState<Who>("shop");
  const [shop, setShop] = useState<ShopKey>("mama");
  const latest = [...v.offers].reverse().find((o) => o.shop === shop);
  const btn = (label: string, a: Action) => (
    <Button key={label} size="small" kind="outline" disabled={busy || v.halted} onClick={() => act(a)}>
      {label}
    </Button>
  );
  return (
    <Panel title="Act" right={<>Runs on this session&apos;s chain</>}>
      <div className={s.actTabs} role="group" aria-label="Act as">
        {(["shop", "clock", "owner", "attacker", "lenders"] as const).map((w) => (
          <Button key={w} size="small" kind={who === w ? "ticket" : "outline"} aria-pressed={who === w} onClick={() => setWho(w)}>
            {{ shop: "Shop", clock: "Clock", owner: "Owner", attacker: "Attacker", lenders: "Lenders" }[w]}
          </Button>
        ))}
      </div>
      {(who === "shop" || who === "attacker" || who === "owner") && (
        <div className={s.shopPick} role="group" aria-label="Which shop">
          <span className="ah-label">Shop</span>
          {SHOP_KEYS.map((k) => (
            <button key={k} type="button" className={s.shopBtn} aria-pressed={shop === k} onClick={() => setShop(k)}>
              {SHOPS[k].name}
            </button>
          ))}
        </div>
      )}
      <div className={s.actions}>
        {who === "shop" && [
          btn("Request offer", { kind: "request", shop }),
          btn(latest ? `Accept offer #${latest.id}` : "Accept latest offer", { kind: "accept", shop }),
          btn("Sell 0.10 tUSD8", { kind: "sale", shop, amount: u(0.1) }),
          btn("Prepay what is owed", { kind: "prepay", shop }),
          btn("Move payout address", { kind: "setPayout", shop }),
        ]}
        {who === "clock" && [
          btn("+1 hour", { kind: "advance", hours: 1 }),
          btn("+1 day", { kind: "advance", days: 1 }),
          btn("+7 days", { kind: "advance", days: 7 }),
          btn("+14 days", { kind: "advance", days: 14 }),
          btn("Trade 7 days", { kind: "market", days: 7, shops: { mama: { perDay: 3, amount: u(0.1) }, bright: { perDay: 1, amount: u(0.05), washPerDay: 1, buyers: 6 }, ryx: { perDay: 2, amount: u(0.05) } } }),
        ]}
        {who === "owner" && [
          btn("Revoke the agent", { kind: "owner", op: "revokeAgent" }),
          btn("Set the agent (14 days)", { kind: "owner", op: "setAgent" }),
          btn("Pause the pool", { kind: "owner", op: "pause" }),
          btn("Resume the pool", { kind: "owner", op: "unpause" }),
          btn(`Write off ${SHOPS[shop].name}`, { kind: "writeOff", shop }),
          btn(`Flag ${SHOPS[shop].name} behind pace`, { kind: "markDelinquent", shop }),
        ]}
        {who === "attacker" && [
          btn("Forge an offer with own key", { kind: "craft", shop, signer: "attacker", terms: { principal: u(1.5) } }),
          btn("Sign with a stolen agent key, 2.00 tUSD8", { kind: "craft", shop, signer: "agent", terms: { principal: u(2) } }),
          btn(latest ? `Raise offer #${latest.id} to 1.50` : "Raise the latest offer", { kind: "tamper", principal: u(1.5) }),
          btn(latest ? `Submit offer #${latest.id} as attacker` : "Submit the latest offer", { kind: "accept", shop, as: "attacker" }),
          btn(latest ? `Replay offer #${latest.id}` : "Replay the latest offer", { kind: "accept", shop }),
          btn("Fake a 0.50 repayment", { kind: "fakeRepay", shop, amount: u(0.5) }),
          btn("Pay one order twice", { kind: "payTwice", shop, amount: u(0.1) }),
          btn("Try to pause the pool", { kind: "owner", op: "pause", as: "attacker" }),
          btn("Try to revoke the agent", { kind: "owner", op: "revokeAgent", as: "attacker" }),
        ]}
        {who === "lenders" && [
          btn("Lender 1 deposits 0.50", { kind: "deposit", lender: "lender1", amount: u(0.5) }),
          btn("Lender 1 withdraws all", { kind: "withdraw", lender: "lender1" }),
          btn("Lender 2 withdraws all", { kind: "withdraw", lender: "lender2" }),
        ]}
      </div>
      {v.snapshot.pool.agent.revoked && who === "attacker" && (
        <p className={s.note}>The agent is revoked. Every attack still runs against the contracts, so you can see what each one returns now.</p>
      )}
    </Panel>
  );
}

// -------------------------------------------------------------------------------------------- live state

function StatePanels({ v }: { v: SimView }) {
  const p = v.snapshot.pool;
  const price = p.totalShares === 0n ? 1_000_000n : (p.totalAssets * 1_000_000n) / p.totalShares;
  const left = p.agent.expiry - v.snapshot.time;
  const sc = scenarioById(v.scenarioId);
  const done = v.ran >= v.total;
  const checks = sc && done ? sc.end(v.snapshot) : [];
  const expected = v.events.filter((e) => e.expected);
  const missed = expected.filter((e) => !e.expected!.met);
  const passed = done && !v.halted && missed.length === 0 && checks.every((c) => c.ok);
  return (
    <>
      <section className={slab.slab} aria-label="Simulated pool">
        <span className={slab.slabLabel}>Pool · simulated</span>
        <span className={`${slab.slabTotal} ah-display`} title={withUnit(exact(p.totalAssets))}>
          {back(p.totalAssets, "headline")} <span className={slab.slabUnit}>tUSD8</span>
        </span>
        <div className={slab.slabPerf} aria-hidden="true" />
        <dl className={slab.stats}>
          <Stat label="Idle" value={backVisible(p.idleCash)} />
          <Stat label="Out" value={backVisible(p.outstanding)} />
          <Stat label="Share price" value={back(price, "ledger")} />
        </dl>
        <div className={slab.slabPerf} aria-hidden="true" />
        <dl className={slab.stats}>
          <Stat label="Agent" value={p.agent.revoked ? "Revoked" : left <= 0 ? "Expired" : `${Math.floor(left / 86_400)}d ${countdown(left % 86_400).split(":")[0]}h left`} />
          <Stat label="Pool" value={p.paused ? "Paused" : "Running"} />
          <Stat label="Lent today" value={`${back(p.dailyToday, "headline")} / ${back(p.limits.dailyCap, "headline")}`} />
        </dl>
      </section>

      <Panel title="Shops">
        <ul className={s.shops}>
          {SHOP_KEYS.map((k) => {
            const sh = v.snapshot.shops[k];
            const a = sh.advance;
            const st = a.status;
            return (
              <li key={k} className={s.shopRow}>
                <div className={s.shopTop}>
                  <span className={s.shopName}>{sh.name}</span>
                  {st === 3 || st === 4 ? <Chip variant="blocked">{STATUS[st]}</Chip> : st === 1 ? <Chip variant="owed">Active</Chip> : <Chip>{STATUS[st]}</Chip>}
                </div>
                <p className={s.shopFacts}>
                  {st === 0 ? (
                    <>
                      {sh.sales} sales · {back(sh.volume, "headline")} tUSD8 so far
                    </>
                  ) : (
                    <>
                      {back(a.principal, "headline")} at {bpsPercent(Number(a.fee * 10_000n / (a.principal || 1n)))} fee · {bpsPercent(a.holdbackBps)} of sales ·{" "}
                      {st === 2 ? "all repaid" : `${owed(sh.remaining, "ledger")} still owed`}
                    </>
                  )}
                </p>
                {st !== 0 && st !== 2 && (
                  <p className={s.shopFacts}>
                    {back(a.repaid, "ledger")} of {owed(a.owed, "ledger")} tUSD8 repaid · term ends {weekdayDayMonth(Number(a.termEnd))}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        <p className={s.note}>
          Lenders · {back(v.snapshot.lenders.lender1.value + v.snapshot.lenders.lender2.value, "headline")} tUSD8 in the pool · {v.snapshot.counters.sales} sales ·{" "}
          {back(v.snapshot.counters.holdbackRepaid, "ledger")} tUSD8 held back
        </p>
      </Panel>

      <Panel title="Invariants" right={<>After every step</>}>
        <ul className={s.invariants}>
          {v.invariants.map((i) => (
            <li key={i.id} className={s.invariant} data-ok={i.ok || undefined} title={i.detail}>
              <span className={s.tick} aria-hidden="true">
                {i.ok ? "✓" : "×"}
              </span>
              <span>{i.label}</span>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title="Verdict" right={done ? <>{passed ? "Passed" : "Failed"}</> : <>After the last step</>}>
        {!done ? (
          <p className={s.note}>
            {expected.length} of {expectedTotal(v)} expected results checked so far
            {missed.length > 0 ? `, ${missed.length} not met` : ", all met"}. Run to the end for the full verdict.
          </p>
        ) : (
          <>
            <div className={s.verdict} data-passed={passed || undefined}>
              <span className={s.tick} aria-hidden="true">
                {passed ? "✓" : "×"}
              </span>
              <span>
                {passed ? "Every expected result met, end state right, no invariant broken." : "Something differs from what the scenario expects."}
              </span>
            </div>
            <table className={s.checks}>
              <thead>
                <tr>
                  <th className="ah-label">Check</th>
                  <th className="ah-label">Expected</th>
                  <th className="ah-label">Actual</th>
                </tr>
              </thead>
              <tbody>
                <tr data-ok={missed.length === 0 || undefined}>
                  <td>Results along the way</td>
                  <td>{expected.length} expected codes</td>
                  <td>{expected.length - missed.length} met</td>
                </tr>
                {checks.map((c) => (
                  <tr key={c.name} data-ok={c.ok || undefined}>
                    <td>{c.name}</td>
                    <td>{c.expected}</td>
                    <td>{c.actual}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className={s.reproduce}>
              Reproduce · scenario <code>{v.scenarioId}</code> · seed <code>{v.seed}</code> · engine <code>ahead-sim/1</code>
            </p>
          </>
        )}
      </Panel>
    </>
  );
}

/** How many expected results the session's actions carry in total. */
function expectedTotal(v: SimView): number {
  return v.events.filter((e) => e.expected).length + (scenarioById(v.scenarioId)?.actions.slice(v.ran).filter((a) => a.expect).length ?? 0);
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className={slab.stat}>
      <dt className={slab.slabLabel}>{label}</dt>
      <dd className={slab.statValue}>{value}</dd>
    </div>
  );
}

/** A one-line description of an action with no note. */
function describe(a: Action): string {
  const name = "shop" in a ? SHOPS[a.shop].name : "";
  switch (a.kind) {
    case "advance":
      return `Time moves ${a.days ? `${a.days} day${a.days === 1 ? "" : "s"}` : `${a.hours} hour${a.hours === 1 ? "" : "s"}`}.`;
    case "market":
      return `${a.days} days of trading.`;
    case "request":
      return `${name} asks the agent for an advance.`;
    case "accept":
      return a.as ? `${a.as === "attacker" ? "The attacker" : SHOPS[a.as as ShopKey]?.name ?? a.as} submits ${possessive(name)} offer.` : `${name} submits its offer to the pool.`;
    case "craft":
      return a.signer === "agent" ? `Someone with the agent's stolen key signs ${name} an offer.` : `The attacker signs ${name} an offer with their own key.`;
    case "tamper":
      return "The attacker edits the latest offer's principal.";
    case "prepay":
      return `${name} prepays from its wallet.`;
    case "sale":
      return `A buyer pays ${name}.`;
    case "deposit":
      return "A lender deposits.";
    case "withdraw":
      return "A lender withdraws.";
    case "owner":
      return `${a.as === "attacker" ? "The attacker tries to" : "The owner will"} ${{ revokeAgent: "revoke the agent", setAgent: "set the agent", pause: "pause the pool", unpause: "resume the pool" }[a.op]}.`;
    case "setLimits":
      return `${a.as === "attacker" ? "The attacker tries to change" : "The owner changes"} the pool's limits.`;
    case "writeOff":
      return `${a.as === "attacker" ? "The attacker tries to write" : "The owner writes"} off ${possessive(name)} advance.`;
    case "markDelinquent":
      return `Someone flags ${name} as behind on repayments.`;
    case "setPayout":
      return `${name} moves its payout address.`;
    case "fakeRepay":
      return `The attacker tells the pool ${name} repaid.`;
    case "payTwice":
      return `A buyer pays the same ${name} order twice.`;
  }
}
