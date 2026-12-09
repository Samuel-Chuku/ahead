"use client";

/**
 * /simulator: press a button, see how Ahead answers. Each button runs one real attempt on a practice chain in the
 * tab: the real AheadPool and AheadCheckout bytecode, and the agent's own underwriting code. Answers are coloured
 * by who said what: an offer or acceptance in its tier's ink, a decline in crimson, a contract refusal on the slab.
 * No lime: nothing here is money that came back through a real sale on Aevum.
 */
import { useRef, useState } from "react";
import { DeclinedChip, TierChip } from "@/components/ahead/Chip";
import { ChevronGlyph, ExternalGlyph } from "@/components/ahead/glyphs";
import { clock } from "@/lib/format";
import { TRIES, TRY_FAMILIES, TRY_GROUPS, type Try } from "@/sim/tries";
import { answerOf, type Answer } from "./answer";
import s from "./Simulator.module.css";
import { useTries, type Run } from "./useTries";

const REPO = process.env.NEXT_PUBLIC_REPO_URL;

export function SimulatorPage() {
  const { runs, press, clear, tryById } = useTries();
  const feed = useRef<HTMLElement>(null);
  /** On a phone the answers sit below the buttons, so bring them into view. */
  const tryIt = (t: Try) => {
    press(t);
    if (window.matchMedia("(max-width: 960px)").matches) feed.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <main className={s.page}>
      <header className={s.head}>
        <span className="ah-label">Simulator</span>
        <h1 className={`${s.title} ah-display`}>Try to break Ahead</h1>
        <p className={s.lede}>
          Press a button. Ahead&apos;s real contracts and the agent&apos;s own code answer, on a practice chain in your browser. No wallet, and
          nothing touches Aevum.
        </p>
        <Key />
      </header>

      <div className={s.layout}>
        <nav className={s.buttons} aria-label="Things to try">
          {TRY_GROUPS.map((g) => (
            <section key={g} className={s.group}>
              <h2 className="ah-label">{g}</h2>
              {g === "Try to cheat"
                ? TRY_FAMILIES.map((f) => <Family key={f.name} name={f.name} blurb={f.blurb} tries={TRIES.filter((t) => t.family === f.name)} onTry={tryIt} />)
                : TRIES.filter((t) => t.group === g).map((t) => (
                    <button key={t.id} type="button" className={s.try} onClick={() => tryIt(t)}>
                      <span>{t.label}</span>
                      <span className="ah-glyph" aria-hidden="true">
                        →
                      </span>
                    </button>
                  ))}
            </section>
          ))}
        </nav>

        <section ref={feed} className={s.feed} aria-label="Answers" aria-live="polite">
          <div className={s.feedHead}>
            <h2 className={s.feedTitle}>Answers</h2>
            {runs.length > 0 && (
              <button type="button" className={s.clear} onClick={clear}>
                Clear
              </button>
            )}
          </div>
          {runs.length === 0 ? (
            <p className={s.empty}>Press any button. Its answer appears here, newest first.</p>
          ) : (
            <ol className={s.cards}>
              {runs.map((r) => (
                <Card key={r.key} run={r} t={tryById(r.tryId)} />
              ))}
            </ol>
          )}
          <p className={s.foot}>
            Every press builds a fresh practice chain and runs the real steps: a month of sales, then your attempt. After each step it checks 10 safety
            rules, such as every tUSD8 being accounted for and no offer working twice.{" "}
            {REPO && (
              <a href={`${REPO}/blob/main/REAL_VS_SIMULATED.md`} target="_blank" rel="noreferrer">
                What&apos;s real here <ExternalGlyph />
              </a>
            )}
          </p>
        </section>
      </div>
    </main>
  );
}

/** A family of cheats: one row that opens to its sub-options, each hitting a different rule. */
function Family({ name, blurb, tries, onTry }: { name: string; blurb: string; tries: Try[]; onTry: (t: Try) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={s.family} data-open={open || undefined}>
      <button type="button" className={s.familyHead} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={s.familyText}>
          <span className={s.familyName}>{name}</span>
          <span className={s.familyBlurb}>
            {blurb} {tries.length} ways.
          </span>
        </span>
        <span className={s.chevron} aria-hidden="true">
          <ChevronGlyph />
        </span>
      </button>
      {open && (
        <div className={s.subs}>
          {tries.map((t) => (
            <button key={t.id} type="button" className={s.sub} onClick={() => onTry(t)}>
              <span>{t.label}</span>
              <span className="ah-glyph" aria-hidden="true">
                →
              </span>
            </button>
          ))}
          <button type="button" className={s.tryAll} onClick={() => tries.forEach(onTry)}>
            Try all {tries.length}
          </button>
        </div>
      )}
    </div>
  );
}

/** How to read the colours, once, above everything. */
function Key() {
  return (
    <ul className={s.key} aria-label="How to read the answers">
      <li>
        <TierChip tier="A">Offer · Accepted</TierChip> The agent offered, or it went through
      </li>
      <li>
        <DeclinedChip>Declined</DeclinedChip> The agent said no, and why
      </li>
      <li>
        <span className={s.blockedChip}>
          <span className={s.hatch} aria-hidden="true" />
          Blocked
        </span>{" "}
        The contract refused it
      </li>
    </ul>
  );
}

function Card({ run, t }: { run: Run; t: Try }) {
  const [open, setOpen] = useState(false);
  if (run.status === "running")
    return (
      <li className={s.card} data-kind="running">
        <span className="ah-label">Running · {t.label}</span>
        <p className={s.headline}>Building the practice chain and trying it…</p>
        <p className={s.attempt}>{t.attempt}</p>
      </li>
    );
  if (run.status === "error" || !run.view)
    return (
      <li className={s.card} data-kind="blocked">
        <span className="ah-label">{t.label}</span>
        <p className={s.headline}>The simulator stopped: {run.error}. Press the button again.</p>
      </li>
    );
  const a = answerOf(t, run.view);
  const steps = run.view.events.filter((e) => e.action >= 0);
  return (
    <li className={s.card} data-kind={a.kind} data-tier={a.tier}>
      <div className={s.cardTop}>
        <Stamp a={a} />
        <span className={`${s.who} ah-label`}>{a.who} answered</span>
      </div>
      <p className={s.headline}>{a.headline}</p>
      {a.detail && <p className={s.detail}>{a.detail}</p>}
      <p className={s.attempt}>
        <span className="ah-label">You tried</span> {t.attempt}
      </p>
      <div className={s.cardFoot}>
        <code className={s.code}>{a.code}</code>
        {a.rule && <span>rule: {a.rule}</span>}
        <span>{a.safe ? "10 safety checks held" : "A safety check failed"}</span>
        {!a.asExpected && <span>expected {t.expect}</span>}
        <button type="button" className={s.steps} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide the steps" : `Show the ${steps.length} steps`}
        </button>
      </div>
      {open && (
        <ol className={s.stepList}>
          {steps.map((e) => (
            <li key={e.seq}>
              <span className={s.stepTime}>{clock(e.at).slice(0, 5)}</span>
              <span className={s.stepWho}>{e.actor}</span>
              <span>{e.title}</span>
              <code className={s.stepCode} data-ok={e.result.ok || undefined}>
                {e.result.code}
              </code>
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

function Stamp({ a }: { a: Answer }) {
  if (a.kind === "offer" || a.kind === "accepted" || a.kind === "repaid") return <TierChip tier={a.tier ?? "A"}>{a.stamp}</TierChip>;
  if (a.kind === "declined") return <DeclinedChip>{a.stamp}</DeclinedChip>;
  return (
    <span className={s.blockedChip}>
      <span className={s.hatch} aria-hidden="true" />
      {a.stamp}
    </span>
  );
}
