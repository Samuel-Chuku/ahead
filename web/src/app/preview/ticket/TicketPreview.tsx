"use client";

import { useState, type ReactNode } from "react";
import { AdvanceTicket } from "@/components/ahead/AdvanceTicket";
import { Button } from "@/components/ahead/Button";
import { DAY, type TicketModel, type TicketRepayment } from "@/lib/ticket";

/*
 * Fixture data for looking at the component. These are not real advances: the hashes are made up and the
 * explorer links go nowhere. Real pages build the model from the agent's /merchants/:address/advance.
 */

const T0 = Date.UTC(2026, 11, 1, 12) / 1000; // accepted 1 Dec 2026, 12:00 UTC
const NOW = T0 + 11 * DAY + 2 * 3600 + 31; // day 12
const MERCHANT = "0x4b11c2d7e51a5e6b0f4b2a1fd6c7e8f9a0b137c2";

/** A made-up 32-byte hex value, the same every render. */
function fakeHash(seed: number): string {
  let x = seed * 2654435761;
  let out = "0x";
  for (let i = 0; i < 64; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out += ((x >>> 16) & 15).toString(16);
  }
  return out;
}

function repayments(n: number, start = T0): TicketRepayment[] {
  return Array.from({ length: n }, (_, i) => ({
    amount: [8_000n, 16_000n, 24_000n, 12_000n][i % 4]!,
    txHash: fakeHash(100 + i),
    orderId: fakeHash(500 + i),
    blockTime: start + Math.floor(((i + 1) * 10 * DAY) / n) + 37 * i,
  }));
}

const sum = (r: TicketRepayment[]) => r.reduce((s, x) => s + x.amount, 0n);

const base: TicketModel = {
  state: "active",
  merchant: MERCHANT,
  tier: "A",
  principal: 1_000_000n,
  owed: 1_060_000n,
  feeBps: 600,
  holdbackBps: 1000,
  termDays: 60,
  offerHash: fakeHash(1),
  repaid: 0n,
  repayments: [],
};

const advance = (o: Partial<TicketModel>): TicketModel => ({
  ...base,
  advanceId: "3",
  acceptTxHash: fakeHash(2),
  acceptedAt: T0,
  dueAt: T0 + 60 * DAY,
  openedBlock: 4_531_980,
  ...o,
});

const activeRepayments = repayments(27);
const behindRepayments = repayments(9);
const fullRepayments = [...repayments(40), { amount: 1_060_000n - sum(repayments(40)), txHash: fakeHash(999), orderId: fakeHash(998), blockTime: T0 + 40 * DAY }];

const txUrl = (hash: string) => `#tx-${hash.slice(2, 10)}`;

export function TicketPreview() {
  const [extra, setExtra] = useState<TicketRepayment[]>([]);
  const [pending, setPending] = useState<bigint | undefined>();
  const [accepting, setAccepting] = useState(false);

  const live = [...activeRepayments, ...extra];
  const sale = (amount: bigint) =>
    setExtra((e) => [...e, { amount, txHash: fakeHash(300 + e.length), orderId: fakeHash(700 + e.length), blockTime: NOW + e.length * 60 }]);

  return (
    <main style={{ maxWidth: 880, margin: "0 auto", padding: "32px 16px 96px", display: "grid", gap: 48 }}>
      <header style={{ display: "grid", gap: 8 }}>
        <span className="ah-label">Development preview · fixture data</span>
        <h1 className="ah-display" style={{ fontSize: "var(--ah-size-h1)", lineHeight: "var(--ah-lh-h1)" }}>
          Advance Ticket
        </h1>
      </header>

      <Section title="Offer (owed)">
        <AdvanceTicket
          model={{ ...base, state: accepting ? "accepting" : "offer", expiresAt: NOW + 42 * 60 + 10 }}
          txUrl={txUrl}
          now={NOW}
          onAccept={() => setAccepting(true)}
        />
        {accepting && (
          <Button kind="outline" size="small" onClick={() => setAccepting(false)}>
            Reset the offer
          </Button>
        )}
      </Section>

      <Section title="Active, with live sales">
        <AdvanceTicket model={advance({ repaid: sum(live), repayments: live })} txUrl={txUrl} now={NOW} pendingHoldback={pending} />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button kind="outline" size="small" glyph="+" onClick={() => sale(8_000n)}>
            Sale with 0.008 back
          </Button>
          <Button kind="outline" size="small" glyph="+" onClick={() => sale(106_000n)}>
            Sale with 0.106 back
          </Button>
          <Button kind="outline" size="small" onClick={() => setPending((p) => (p ? undefined : 53_000n))}>
            {pending ? "Confirm the pending sale" : "Pending sale"}
          </Button>
        </div>
      </Section>

      <Section title="Behind (delinquent)">
        <AdvanceTicket
          model={advance({ state: "behind", repaid: sum(behindRepayments), repayments: behindRepayments })}
          txUrl={txUrl}
          now={T0 + 65 * DAY}
        />
      </Section>

      <Section title="Repaid">
        <AdvanceTicket
          model={advance({
            state: "repaid",
            repaid: 1_060_000n,
            repayments: fullRepayments,
            closed: { blockNumber: 4_540_002, blockTime: T0 + 40 * DAY + 600, txHash: fakeHash(999) },
          })}
          txUrl={txUrl}
          now={T0 + 41 * DAY}
        />
      </Section>

      <Section title="Expired offer">
        <AdvanceTicket model={{ ...base, state: "offer", tier: "B", expiresAt: NOW - 60 }} txUrl={txUrl} now={NOW} onAccept={() => {}} />
      </Section>
    </main>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ display: "grid", gap: 16 }}>
      <h2 className="ah-label">{title}</h2>
      {children}
    </section>
  );
}
