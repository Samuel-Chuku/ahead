"use client";

import { aheadPoolAbi, erc20Abi } from "@aevum-kit/aevum";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError, type Hex } from "viem";
import { useAccount, useConfig, useWriteContract } from "wagmi";
import { waitForTransactionReceipt } from "wagmi/actions";
import { Button } from "@/components/ahead/Button";
import { FaucetLink, needsFaucet } from "@/components/ahead/FaucetLink";
import { TxRef } from "@/components/ahead/TxRef";
import { Panel } from "@/components/merchant/Region";
import { back, exact, parseUnits6, withUnit } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import { lendErrorCopy, sharesForDeposit, sharesToWithdraw, valueOf, withdrawable } from "@/lib/pool";
import s from "./Lend.module.css";
import type { PoolView } from "./usePoolState";

type Mode = "deposit" | "withdraw";
type Stage = "idle" | "approving" | "depositing" | "withdrawing";

/** The typed amount as raw units, or null if it isn't one (more than 6 decimals, letters, empty). */
function parse(text: string): bigint | null {
  try {
    return text.trim() === "" ? null : parseUnits6(text);
  } catch {
    return null;
  }
}

/** Why a wallet or pool call failed, in plain words. */
function walletError(err: unknown): string {
  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof UserRejectedRequestError)) return "Your wallet rejected the transaction. Nothing moved.";
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName) return lendErrorCopy(revert.data.errorName);
    if (/insufficient funds/i.test(err.message)) return "Not enough tQDAY for gas. Get some from the faucet and try again.";
    return err.shortMessage;
  }
  return err instanceof Error ? err.message : "The wallet call failed. Try again.";
}

/**
 * Deposit and withdraw. A deposit takes two transactions the first time (letting the pool take the amount,
 * then the deposit); a withdrawal is one, paid only from idle cash. Every outcome shows here, in this panel.
 */
export function LendPanel({ v, index }: { v: PoolView; index: string }) {
  const { net } = useNetwork();
  const { chainId } = useAccount();
  const config = useConfig();
  const qc = useQueryClient();
  const { openConnectModal } = useConnectModal();
  const { writeContractAsync } = useWriteContract();

  const [mode, setMode] = useState<Mode>("deposit");
  const [text, setText] = useState("");
  const [stage, setStage] = useState<Stage>("idle");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ mode: Mode; amount: bigint; hash: Hex } | null>(null);

  const p = v.state;
  const mine = v.mine;
  const amount = parse(text);
  const busy = stage !== "idle";
  const wrongNetwork = Boolean(v.lender && chainId !== net.chain.id);
  const position = p && mine ? valueOf(p, mine.shares) : undefined;
  const canWithdraw = p && mine ? withdrawable(p, mine.shares) : undefined;
  const max = mode === "deposit" ? mine?.balance : canWithdraw;

  // What's wrong with the amount, before the wallet is asked: the help line turns into this.
  let problem: string | null = null;
  if (text.trim() !== "" && amount === null) problem = "Enter an amount in tUSD8, up to 6 decimals.";
  else if (amount === 0n) problem = "Enter an amount above zero.";
  else if (amount && p && mine && mode === "deposit") {
    if (amount > mine.balance) problem = `Above your wallet's ${withUnit(back(mine.balance, "headline"))}.`;
    else if (sharesForDeposit(p, amount) === 0n) problem = lendErrorCopy("ZeroShares");
  } else if (amount && p && mine && mode === "withdraw") {
    if (position !== undefined && amount > position) problem = `Above your position of ${withUnit(back(position, "headline"))}.`;
    else if (canWithdraw !== undefined && amount > canWithdraw) problem = `Above the ${withUnit(back(canWithdraw, "headline"))} you can take out now: the rest is out on advances.`;
  }
  const needsApproval = mode === "deposit" && amount !== null && mine !== undefined && mine.allowance < amount;

  async function run() {
    if (!v.pool || !v.token || !p || !mine || amount === null || amount === 0n || problem) return;
    setError(null);
    setDone(null);
    try {
      let hash: Hex;
      if (mode === "deposit") {
        if (mine.allowance < amount) {
          setStage("approving");
          const h = await writeContractAsync({ address: v.token, abi: erc20Abi, functionName: "approve", args: [v.pool, amount], chainId: net.chain.id });
          const r = await waitForTransactionReceipt(config, { hash: h, chainId: net.chain.id });
          if (r.status !== "success") throw new Error("Letting the pool take the amount reverted on chain. Nothing moved.");
        }
        setStage("depositing");
        hash = await writeContractAsync({ address: v.pool, abi: aheadPoolAbi, functionName: "deposit", args: [amount], chainId: net.chain.id });
      } else {
        const shares = sharesToWithdraw(p, mine.shares, amount);
        if (shares === null) throw new Error(lendErrorCopy("InsufficientLiquidity"));
        setStage("withdrawing");
        hash = await writeContractAsync({ address: v.pool, abi: aheadPoolAbi, functionName: "withdraw", args: [shares], chainId: net.chain.id });
      }
      const r = await waitForTransactionReceipt(config, { hash, chainId: net.chain.id });
      if (r.status !== "success") throw new Error(`The ${mode === "deposit" ? "deposit" : "withdrawal"} reverted on chain. Nothing moved.`);
      setDone({ mode, amount, hash });
      setText("");
      await v.refetch();
      void qc.invalidateQueries({ queryKey: ["agent", "pool"] });
    } catch (err) {
      setError(walletError(err));
    } finally {
      setStage("idle");
    }
  }

  const label = amount && amount > 0n && !problem ? ` ${withUnit(back(amount, "headline"))}` : "";
  let action: ReactNode;
  if (v.missing) action = null;
  else if (!v.lender)
    action = (
      <Button kind="outline" className={s.wide} onClick={openConnectModal}>
        Connect a wallet to lend
      </Button>
    );
  else
    action = (
      <Button
        className={s.wide}
        glyph={mode === "deposit" ? "+" : "→"}
        busy={busy}
        disabled={amount === null || amount === 0n || Boolean(problem) || wrongNetwork || !mine || (mode === "deposit" && v.paused === true)}
        onClick={run}
      >
        {stage === "approving"
          ? `Approving${label}…`
          : stage === "depositing"
            ? "Depositing… waiting for block"
            : stage === "withdrawing"
              ? "Withdrawing… waiting for block"
              : mode === "deposit"
                ? `Deposit${label}`
                : `Withdraw${label}`}
      </Button>
    );

  return (
    <Panel index={index} title="Lend">
      <div className={s.form}>
        {v.lender && (
          <div className={s.position}>
            <div className={s.positionItem}>
              <span className="ah-label">Your position</span>
              <span className={s.positionValue} title={position !== undefined ? withUnit(exact(position)) : undefined}>
                {position !== undefined ? withUnit(back(position, "headline")) : "…"}
              </span>
            </div>
            <div className={s.positionItem}>
              <span className="ah-label">Can take out now</span>
              <span className={s.positionValue} title={canWithdraw !== undefined ? withUnit(exact(canWithdraw)) : undefined}>
                {canWithdraw !== undefined ? withUnit(back(canWithdraw, "headline")) : "…"}
              </span>
            </div>
          </div>
        )}

        <div className={s.segment} role="group" aria-label="Deposit or withdraw">
          {(["deposit", "withdraw"] as const).map((m) => (
            <Button
              key={m}
              size="small"
              kind={mode === m ? "ticket" : "outline"}
              aria-pressed={mode === m}
              disabled={busy}
              onClick={() => {
                setMode(m);
                setError(null);
                setDone(null);
              }}
            >
              {m === "deposit" ? "Deposit" : "Withdraw"}
            </Button>
          ))}
        </div>

        <div className={s.field}>
          <label className="ah-label" htmlFor="lend-amount">
            Amount
          </label>
          <div className={s.amountBox}>
            <input
              id="lend-amount"
              className={`${s.amountInput} ah-display`}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={text}
              disabled={busy}
              aria-invalid={Boolean(problem) || undefined}
              aria-describedby="lend-help"
              onChange={(e) => {
                setText(e.target.value.replace(",", "."));
                setError(null);
              }}
            />
            <span className={s.amountUnit}>tUSD8</span>
          </div>
          <div className={s.fieldFoot}>
            <span id="lend-help" className={s.help}>
              {problem ? (
                <span className={s.helpError}>
                  <span className={s.swatch} aria-hidden="true" />
                  {problem}
                </span>
              ) : mode === "deposit" ? (
                mine ? `In your wallet: ${withUnit(back(mine.balance, "headline"))}` : "Deposits earn the fee as sales repay advances."
              ) : (
                "Paid from the pool's idle cash."
              )}
            </span>
            {max !== undefined && max > 0n && (
              <button type="button" className={s.textAction} disabled={busy} onClick={() => setText(exact(max))}>
                Max
              </button>
            )}
          </div>
        </div>

        {action}
        {needsApproval && !busy && !problem && (
          <span className={s.note}>
            Two transactions: the first lets the pool take the amount, the second deposits it. Each needs a little tQDAY for gas. Free tQDAY and tUSD8:{" "}
            <FaucetLink />
          </span>
        )}
        {wrongNetwork && <Notice>Your wallet is on another network. Switch to {net.label} to lend.</Notice>}
        {mode === "deposit" && v.paused && <Notice>{lendErrorCopy("EnforcedPause")}</Notice>}
        {error && <Notice>{error}</Notice>}
        {done && (
          <div className={s.done}>
            <span>
              {done.mode === "deposit" ? "Deposited" : "Withdrew"} {withUnit(back(done.amount, "headline"))}
            </span>
            <TxRef hash={done.hash} />
          </div>
        )}
      </div>
    </Panel>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className={s.notice} role="alert">
      <span className={s.swatch} aria-hidden="true" />
      <span>
        {children} {typeof children === "string" && needsFaucet(children) && <FaucetLink />}
      </span>
    </p>
  );
}
