"use client";

import { aheadPoolAbi, erc20Abi } from "@aevum-kit/aevum";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError, type Address, type Hex } from "viem";
import { useAccount, useConfig, useReadContracts, useWriteContract } from "wagmi";
import { readContract, waitForTransactionReceipt } from "wagmi/actions";
import { AdvanceTicket } from "@/components/ahead/AdvanceTicket";
import { Button } from "@/components/ahead/Button";
import { FaucetLink, needsFaucet } from "@/components/ahead/FaucetLink";
import { ChevronGlyph } from "@/components/ahead/glyphs";
import { TxRef } from "@/components/ahead/TxRef";
import l from "@/components/lend/Lend.module.css";
import { useToken } from "@/components/useToken";
import { back, exact, owed, percent, withUnit } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import { amountToSend, checkRepay, maxRepay, repayEffect, repayErrorCopy, type RepayState } from "@/lib/repay";
import type { TicketModel } from "@/lib/ticket";
import s from "./Repay.module.css";

/** Why a wallet or pool call failed, in plain words. */
function repayError(err: unknown): string {
  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof UserRejectedRequestError)) return "Your wallet rejected the transaction. Nothing was repaid.";
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName) return repayErrorCopy(revert.data.errorName);
    if (/insufficient funds/i.test(err.message)) return "Not enough tQDAY for gas. Get some from the faucet and try again.";
    return err.shortMessage;
  }
  return err instanceof Error ? err.message : "The wallet call failed. Try again.";
}

/**
 * The shop's own open advance: its ticket, with a small Repay early control beside the principal. The control
 * opens a box inside the ticket: an amount, and what repaying it would change. The pool only takes this from the
 * shop's wallet. One transaction lets the pool take the amount, the next repays.
 */
export function RepayableTicket({ model, merchant, pool }: { model: TicketModel; merchant: Address; pool: Address }) {
  const { net } = useNetwork();
  const { chainId } = useAccount();
  const config = useConfig();
  const qc = useQueryClient();
  const token = useToken();
  const { writeContractAsync } = useWriteContract();

  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [stage, setStage] = useState<"idle" | "approving" | "repaying">("idle");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ amount: bigint; hash: Hex } | null>(null);
  const uid = useId();
  const toggle = useRef<HTMLSpanElement>(null);

  const id = net.chain.id;
  const t = { address: token.address, abi: erc20Abi, chainId: id } as const;
  const reads = useReadContracts({
    allowFailure: false,
    contracts: [
      { address: pool, abi: aheadPoolAbi, functionName: "activeAdvance", args: [merchant], chainId: id },
      { ...t, functionName: "balanceOf", args: [merchant] },
      { ...t, functionName: "allowance", args: [merchant, pool] },
    ],
    query: { enabled: open && Boolean(token.address), refetchInterval: 15_000, refetchOnWindowFocus: true },
  });
  const r = reads.data as readonly [RepayState, bigint, bigint] | undefined;
  const [adv, balance, allowance] = r ?? [null, 0n, 0n];
  const remaining = adv ? adv.owed - adv.repaid : 0n;
  const { amount, problem } = adv ? checkRepay(text, remaining, balance) : { amount: null, problem: null };
  const effect = adv && amount !== null && !problem ? repayEffect(adv, amount) : null;
  const busy = stage !== "idle";
  const wrongNetwork = chainId !== id;
  const ready = effect !== null && !wrongNetwork;

  async function run() {
    if (!effect || wrongNetwork || amount === null || !token.address) return;
    setError(null);
    setDone(null);
    try {
      if (allowance < amount) {
        setStage("approving");
        const h = await writeContractAsync({ address: token.address, abi: erc20Abi, functionName: "approve", args: [pool, amount], account: merchant, chainId: id });
        const a = await waitForTransactionReceipt(config, { hash: h, chainId: id });
        if (a.status !== "success") throw new Error("Letting the pool take the amount reverted on chain. Nothing was repaid.");
      }
      setStage("repaying");
      const now = await readContract(config, { address: pool, abi: aheadPoolAbi, functionName: "remaining", args: [merchant], chainId: id });
      const send = amountToSend(amount, remaining, now);
      if (send === null) throw new Error(repayErrorCopy(now === 0n ? "NoOpenBalance" : "OverRepayment"));
      const hash = await writeContractAsync({ address: pool, abi: aheadPoolAbi, functionName: "prepay", args: [send], account: merchant, chainId: id });
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: id });
      if (receipt.status !== "success") throw new Error("The repayment reverted on chain. Nothing was repaid.");
      setDone({ amount: send, hash });
      setText("");
      void qc.invalidateQueries({ queryKey: ["agent"] });
    } catch (err) {
      setError(repayError(err));
    } finally {
      await reads.refetch();
      setStage("idle");
    }
  }

  function close() {
    if (busy) return;
    setOpen(false);
    toggle.current?.querySelector("button")?.focus();
  }

  const pick = (n: bigint) => {
    setText(exact(n));
    setError(null);
    setDone(null);
  };
  // A quarter, half, or everything left (or the whole wallet, when it holds less).
  const picks: [string, bigint][] = adv
    ? [
        ["25%", remaining / 4n],
        ["50%", remaining / 2n],
        ["All", maxRepay(remaining, balance)],
      ]
    : [];

  const action = (
    <span ref={toggle} className={s.toggle}>
      <Button size="small" kind="outline" aria-expanded={open} aria-controls={open ? `${uid}-box` : undefined} onClick={() => (open ? close() : setOpen(true))}>
        Repay early
        <span className={s.chevron} data-open={open} aria-hidden="true">
          <ChevronGlyph />
        </span>
      </Button>
    </span>
  );

  const panel = open && (
    <div id={`${uid}-box`} className={s.box} role="group" aria-label="Repay early" onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className={s.enter}>
        <div className={s.enterHead}>
          <label className="ah-label" htmlFor={`${uid}-amount`}>
            Repay from your wallet
          </label>
          <div className={s.picks}>
            {picks.map(([label, n]) => (
              <button key={label} type="button" className={l.textAction} disabled={busy || n === 0n || n > balance} onClick={() => pick(n)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className={s.amountBox}>
          <input
            id={`${uid}-amount`}
            className={`${s.amountInput} ah-display`}
            inputMode="decimal"
            autoComplete="off"
            autoFocus
            placeholder="0.00"
            value={text}
            disabled={busy}
            aria-invalid={Boolean(problem) || undefined}
            aria-describedby={`${uid}-help`}
            onChange={(e) => {
              setText(e.target.value.replace(",", "."));
              setError(null);
              setDone(null);
            }}
          />
          <span className={l.amountUnit}>tUSD8</span>
        </div>
        <span id={`${uid}-help`} className={l.help}>
          {problem ? (
            <span className={l.helpError}>
              <span className={l.swatch} aria-hidden="true" />
              {problem}
            </span>
          ) : adv ? (
            `In your wallet: ${withUnit(back(balance, "ledger"))}`
          ) : reads.isError ? (
            "Can't read your balance right now. Trying again."
          ) : (
            "Reading your balance…"
          )}
        </span>
        <Button size="small" className={`${l.wide} ${s.send}`} busy={busy} disabled={!ready} onClick={run}>
          {stage === "approving" ? "1 of 2 · Approving…" : stage === "repaying" ? "Repaying…" : `Repay${effect ? ` ${withUnit(back(amount!, "ledger"))}` : ""}`}
        </Button>
      </div>

      <div className={s.effects}>
        <dl className={s.list} aria-live="polite">
        <Effect label="Left to repay" now={adv ? owed(remaining, "ledger") : "…"} after={effect && owed(effect.left, "ledger")} />
        <Effect label="Paid off" now={adv ? percent(adv.repaid, adv.owed) : "…"} after={effect && percent(effect.repaid, adv!.owed)} />
        {effect && (
          <>
            <Effect label="Goes to principal" now={back(effect.principalPart, "ledger")} />
            <Effect label="Goes to the fee" now={back(effect.feePart, "ledger")} />
            {effect.left > 0n && effect.salesLeft !== null && <Effect label="Sales to clear the rest" now={owed(effect.salesLeft, "ledger")} />}
          </>
        )}
        </dl>
        <p className={s.note}>
          {effect?.left === 0n
            ? "Closes the advance: you keep 100% of every sale after it."
            : adv && `The fee is fixed at ${withUnit(owed(adv.owed - adv.principal, "ledger"))}. Repaying early doesn't change it.`}
        </p>
      </div>

      {(wrongNetwork || error || done) && (
        <div className={s.result}>
          {wrongNetwork && <Notice>{`Your wallet is on another network. Switch to ${net.label} to repay.`}</Notice>}
          {error && <Notice>{error}</Notice>}
          {done && (
            <div className={l.done} role="status">
              <span>Repaid {withUnit(back(done.amount, "ledger"))}</span>
              <TxRef hash={done.hash} />
            </div>
          )}
        </div>
      )}
    </div>
  );

  return <AdvanceTicket model={model} principalAction={action} principalPanel={panel} />;
}

/** One figure, and what it becomes if the amount is repaid. */
function Effect({ label, now, after }: { label: string; now: string; after?: string | null }) {
  return (
    <div className={s.effect}>
      <dt>{label}</dt>
      <dd>
        {after ? (
          <>
            <span className={s.was}>{now}</span> <span className="ah-glyph">→</span> {after}
          </>
        ) : (
          now
        )}
      </dd>
    </div>
  );
}

function Notice({ children }: { children: string }) {
  return (
    <p className={l.notice} role="alert">
      <span className={l.swatch} aria-hidden="true" />
      <span>
        {children} {needsFaucet(children) && <FaucetLink />}
      </span>
    </p>
  );
}
