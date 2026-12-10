"use client";

import { aheadPoolAbi, erc20Abi } from "@aevum-kit/aevum";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError, type Address, type Hex } from "viem";
import { useAccount, useConfig, useReadContracts, useWriteContract } from "wagmi";
import { readContract, waitForTransactionReceipt } from "wagmi/actions";
import { Button } from "@/components/ahead/Button";
import { FaucetLink, needsFaucet } from "@/components/ahead/FaucetLink";
import { TxRef } from "@/components/ahead/TxRef";
import l from "@/components/lend/Lend.module.css";
import { useToken } from "@/components/useToken";
import { back, exact, owed, withUnit } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import { amountToSend, checkRepay, maxRepay, repayErrorCopy } from "@/lib/repay";
import m from "./Merchant.module.css";
import { Panel } from "./Region";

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
 * A shop repaying its own open advance from its wallet, in part or in full, instead of waiting for sales. The
 * pool only takes this from the shop's wallet. One transaction lets the pool take the amount, the next repays.
 */
export function RepayEarly({ merchant, pool }: { merchant: Address; pool: Address }) {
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

  const id = net.chain.id;
  const t = { address: token.address, abi: erc20Abi, chainId: id } as const;
  const reads = useReadContracts({
    allowFailure: false,
    contracts: [
      { address: pool, abi: aheadPoolAbi, functionName: "remaining", args: [merchant], chainId: id },
      { ...t, functionName: "balanceOf", args: [merchant] },
      { ...t, functionName: "allowance", args: [merchant, pool] },
    ],
    query: { enabled: Boolean(token.address), refetchInterval: 15_000, refetchOnWindowFocus: true },
  });
  const r = reads.data as readonly [bigint, bigint, bigint] | undefined;
  const [remaining, balance, allowance] = r ?? [0n, 0n, 0n];
  const { amount, problem } = r ? checkRepay(text, remaining, balance) : { amount: null, problem: null };
  const busy = stage !== "idle";
  const wrongNetwork = chainId !== id;
  const ready = r !== undefined && amount !== null && !problem && !wrongNetwork;

  async function run() {
    if (!ready || amount === null || !token.address) return;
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

  const left = r ? withUnit(owed(remaining, "ledger")) : "…";
  return (
    <Panel title="Repay early" right={open ? <>Left <span className="ah-case">{left}</span></> : undefined}>
      {!open ? (
        <div className={m.requestRow}>
          <p className={m.teach}>Pay off some or all of the {left} left from your wallet, and keep more of your next sales.</p>
          <Button kind="outline" onClick={() => setOpen(true)}>
            Repay early
          </Button>
        </div>
      ) : (
        <div className={l.form}>
          <div className={l.field}>
            <label className="ah-label" htmlFor="repay-amount">
              Amount
            </label>
            <div className={l.amountBox}>
              <input
                id="repay-amount"
                className={`${l.amountInput} ah-display`}
                inputMode="decimal"
                autoComplete="off"
                autoFocus
                placeholder="0.00"
                value={text}
                disabled={busy}
                aria-invalid={Boolean(problem) || undefined}
                aria-describedby="repay-help"
                onChange={(e) => {
                  setText(e.target.value.replace(",", "."));
                  setError(null);
                  setDone(null);
                }}
              />
              <span className={l.amountUnit}>tUSD8</span>
            </div>
            <div className={l.fieldFoot}>
              <span id="repay-help" className={l.help}>
                {problem ? (
                  <span className={l.helpError}>
                    <span className={l.swatch} aria-hidden="true" />
                    {problem}
                  </span>
                ) : amount !== null ? (
                  amount === remaining ? "Closes the advance. You keep 100% of every sale after it." : `Leaves ${withUnit(owed(remaining - amount, "ledger"))} for your sales to repay.`
                ) : r ? (
                  `In your wallet: ${withUnit(back(balance, "ledger"))}`
                ) : reads.isError ? (
                  "Can't read your balance right now. Trying again."
                ) : (
                  "Reading your balance…"
                )}
              </span>
              {r && maxRepay(remaining, balance) > 0n && (
                <button type="button" className={l.textAction} disabled={busy} onClick={() => setText(exact(maxRepay(remaining, balance)))}>
                  Max
                </button>
              )}
            </div>
          </div>

          <Button className={l.wide} glyph="→" busy={busy} disabled={!ready} onClick={run}>
            {stage === "approving"
              ? "Approving… waiting for block"
              : stage === "repaying"
                ? "Repaying… waiting for block"
                : `Repay${amount !== null && !problem ? ` ${withUnit(back(amount, "ledger"))}` : ""}`}
          </Button>
          {ready && allowance < amount! && !busy && <span className={l.note}>Two confirmations in your wallet: approve, then repay.</span>}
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
    </Panel>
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
