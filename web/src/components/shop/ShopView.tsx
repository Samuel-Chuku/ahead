"use client";

import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useState, type ReactNode } from "react";
import { useSignTypedData } from "wagmi";
import { Button } from "@/components/ahead/Button";
import { Chip } from "@/components/ahead/Chip";
import { CopyButton } from "@/components/ahead/CopyButton";
import { TxRef } from "@/components/ahead/TxRef";
import { back, bpsPercent, shortAddress, shortOrder, withUnit } from "@/lib/format";
import { merchantName } from "@/lib/merchant";
import { useNetwork } from "@/lib/network";
import { CATALOG, MAX_LINES, SHOP_MERCHANT } from "@/lib/shop";
import s from "./Shop.module.css";
import { usePay } from "./usePay";

/** /shop: Mama's Provisions. Pick up to four items and pay without gas; Ahead's relayer submits the sale. */
export function ShopView() {
  const merchant = SHOP_MERCHANT;
  const [picked, setPicked] = useState<string[]>(["loaf", "basil"]);
  const p = usePay(merchant, picked);
  const { signTypedDataAsync } = useSignTypedData();
  const { openConnectModal } = useConnectModal();
  const { net } = useNetwork();
  const name = merchant ? (merchantName(merchant) ?? "The shop") : "The shop";

  const locked = p.stage === "signing" || p.stage === "submitting" || p.stage === "confirming" || p.stage === "paid";
  const toggle = (id: string) => setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : cur.length < MAX_LINES ? [...cur, id] : cur));
  const lines = CATALOG.filter((i) => picked.includes(i.id));

  const holdback = p.paid ? p.paid.holdback : (p.split?.[0] ?? 0n);
  const toMerchant = p.amount - holdback;
  const hasHoldback = holdback > 0n;

  // The one ticket button: pay, or what's needed before paying.
  let action;
  if (!merchant) action = <Notice>The shop isn&apos;t set up yet: its merchant address is missing.</Notice>;
  else if (!p.buyer)
    action = (
      <Button kind="outline" className={s.payButton} onClick={openConnectModal}>
        Connect a wallet to pay
      </Button>
    );
  else if (p.stage !== "paid")
    action = (
      <Button
        className={s.payButton}
        glyph="→"
        busy={p.stage === "signing" || p.stage === "submitting" || p.stage === "confirming"}
        disabled={picked.length === 0 || p.wrongNetwork || p.relayEnabled === false}
        onClick={() => p.pay(signTypedDataAsync)}
      >
        {p.stage === "signing"
          ? "Sign in your wallet"
          : p.stage === "submitting" || p.stage === "confirming"
            ? "Paying… waiting for block"
            : `Pay ${withUnit(back(p.amount, "headline"))}`}
      </Button>
    );

  return (
    <main className={s.page}>
      <header className={s.headText}>
        <span className="ah-label">Shop</span>
        <h1 className={`${s.title} ah-display`}>{name}</h1>
      </header>
      <p className={s.lede}>
        A demo shop on Aevum testnet. Every sale here goes through the Ahead checkout: it builds the shop&apos;s history, and while the shop has an
        advance, a share of each sale goes back to the pool.
      </p>

      <div className={s.cols}>
        <section className={s.panel} aria-label="Items">
          <h2 className={s.panelTitle}>
            <span className={s.index}>01</span>Today&apos;s provisions
          </h2>
          <div className={s.items}>
            {CATALOG.map((i) => {
              const on = picked.includes(i.id);
              return (
                <div key={i.id} className={s.item}>
                  <span>{i.name}</span>
                  <span className={s.price}>{back(i.price, "headline")}</span>
                  <Button kind="outline" size="small" glyph={on ? undefined : "+"} disabled={locked} onClick={() => toggle(i.id)} aria-pressed={on}>
                    {on ? "Remove" : "Add"}
                  </Button>
                </div>
              );
            })}
          </div>
        </section>

        <section className={s.receipt} aria-label="Receipt">
          <span className={s.store}>{name}</span>
          {merchant && (
            <span className={s.storeAddr}>
              {shortAddress(merchant)}
              <CopyButton value={merchant} label="Copy the shop's address" />
            </span>
          )}

          <div className={s.lines}>
            {lines.length === 0 && <span className={s.noLines}>Add an item to start an order.</span>}
            {lines.map((i) => (
              <div key={i.id} className={s.line}>
                <span>{i.name}</span>
                <span className={s.lineAmount}>{back(i.price, "headline")}</span>
              </div>
            ))}
          </div>
          <div className={s.perf} aria-hidden="true" />
          <div className={s.total}>
            <span className="ah-label">Total</span>
            <span className={`${s.totalValue} ah-display`}>{withUnit(back(p.amount, "headline"))}</span>
          </div>

          {hasHoldback && p.amount > 0n && (
            <>
              <div className={s.splitBar} role="img" aria-label={`${back(toMerchant, "ledger")} to the shop, ${back(holdback, "ledger")} back to the pool`}>
                <span className={s.splitMerchant} style={{ flexGrow: Number(toMerchant) }} />
                <span className={`${s.splitHoldback} ${p.paid ? s.splitHoldbackPaid : ""}`} style={{ flexGrow: Number(holdback) }} />
              </div>
              <div className={s.splitRow}>
                <span className={s.splitText}>
                  {p.paid ? `${back(holdback, "ledger")} went back to the Ahead pool` : `${back(holdback, "ledger")} of this goes to the Ahead pool`}
                </span>
                {p.holdbackBps ? <Chip>Holdback {bpsPercent(p.holdbackBps)}</Chip> : null}
              </div>
            </>
          )}

          {action}
          {p.stage !== "paid" && <span className={s.note}>No gas needed. You sign; Ahead&apos;s relayer submits.</span>}
          {p.wrongNetwork && <Notice>Your wallet is on another network. Switch to {net.label} to pay.</Notice>}
          {p.relayEnabled === false && <Notice>Gasless checkout is off right now. Paying needs the shop&apos;s relayer.</Notice>}
          {p.error && <Notice>{p.error}</Notice>}

          {p.paid && (
            <>
              <div className={s.perf} aria-hidden="true" />
              <div className={s.paidRow}>
                <Chip>Paid</Chip>
                <TxRef hash={p.paid.txHash} />
              </div>
              <div className={s.paidRow}>
                <span className={s.order}>
                  Order {shortOrder(p.paid.orderId)}
                  <CopyButton value={p.paid.orderId} label="Copy the order ID" />
                </span>
              </div>
              <button
                type="button"
                className={s.again}
                onClick={() => {
                  p.reset();
                  setPicked(["loaf", "basil"]);
                }}
              >
                Start a new order
              </button>
            </>
          )}
        </section>
      </div>
    </main>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className={s.error} role="alert">
      <span className={s.hatch} aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}
