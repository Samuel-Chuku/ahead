"use client";

import { aheadCheckoutAbi, aheadPoolAbi } from "@aevum-kit/aevum";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError, toHex, type Address, type Hex } from "viem";
import { useReadContract, useSignTypedData, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { AdvanceTicket } from "@/components/ahead/AdvanceTicket";
import { Button } from "@/components/ahead/Button";
import { FaucetLink, needsFaucet } from "@/components/ahead/FaucetLink";
import { DecidingStrip, DecisionResultStrip } from "@/components/agent/DecisionStrip";
import { agent, AgentError, type OfferResult } from "@/lib/agent";
import { acceptErrorCopy, declineCopy, errorCopy, ticketFromAdvance, ticketFromOffer } from "@/lib/merchant";
import { useNetwork } from "@/lib/network";
import { useAdvance, useCurrentOffer, useDecisions, useFeatures } from "@/lib/useAgent";
import s from "./Merchant.module.css";
import { Loading, Panel, RegionError } from "./Region";
import { RepayEarly } from "./RepayEarly";

/** The pool, read from the checkout so the web app needs no second address setting. */
function usePool() {
  const { net } = useNetwork();
  const q = useReadContract({ address: net.checkout, abi: aheadCheckoutAbi, functionName: "pool", chainId: net.chain.id, query: { enabled: Boolean(net.checkout) } });
  return q.data as Address | undefined;
}

/** Why a wallet or contract call failed, in plain words. */
function walletError(err: unknown): string {
  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof UserRejectedRequestError)) return errorCopy("user_rejected");
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName) return acceptErrorCopy(revert.data.errorName);
    if (/insufficient funds/i.test(err.message)) return "Not enough tQDAY for gas. Get some from the faucet and accept again.";
    return err.shortMessage;
  }
  return err instanceof Error ? err.message : "The wallet call failed. Try again.";
}

/**
 * The top of the merchant page. In order of what exists:
 *  - an open advance (or the last one, closed): its ticket, filling from real sales; the shop's own wallet can
 *    also repay it early
 *  - an open offer: the offer ticket, with Accept for the merchant's own wallet
 *  - otherwise: the request panel, with Request offer for the merchant's own wallet
 * Errors show inside this region, never as a toast.
 */
export function TicketRegion({ merchant, isOwner, index }: { merchant: string; isOwner: boolean; index: string }) {
  const { net } = useNetwork();
  const qc = useQueryClient();
  const adv = useAdvance(merchant);
  const current = useCurrentOffer(merchant);
  const decisions = useDecisions();
  const features = useFeatures(merchant);
  const pool = usePool();

  const [requested, setRequested] = useState<OfferResult | null>(null);
  // Asking takes two steps: the merchant signs the request, then the agent decides.
  const [phase, setPhase] = useState<"idle" | "signing" | "deciding">("idle");
  const requesting = phase !== "idle";
  const [error, setError] = useState<string | null>(null);

  const { signTypedDataAsync } = useSignTypedData();
  const write = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash: write.data, chainId: net.chain.id, query: { enabled: Boolean(write.data) } });

  const advance = adv.data?.advance ?? null;
  const open = advance && (advance.status === "active" || advance.status === "delinquent");
  const offer = requested?.decision === "offer" ? requested : current.data ?? null;
  // Accepting lasts from the wallet prompt until the indexer has the advance for this offer.
  const accepted = Boolean(advance && offer && advance.offerHash.toLowerCase() === offer.offerHash?.toLowerCase());
  const accepting = (write.isPending || Boolean(write.data)) && !accepted && !write.isError && receipt.status !== "error";

  // Once per accepted offer: clear the request and the write, refetch the offer. `write` is a new object every
  // render and reset() re-renders, so the effect keys on the advance's offer hash and reads reset from a ref.
  const resetWrite = useRef(write.reset);
  resetWrite.current = write.reset;
  const acceptedHash = accepted ? advance!.offerHash.toLowerCase() : null;
  useEffect(() => {
    if (!acceptedHash) return;
    setRequested(null);
    resetWrite.current();
    void qc.invalidateQueries({ queryKey: ["agent", "offer"] });
  }, [acceptedHash, qc]);
  useEffect(() => {
    if (write.error) setError(walletError(write.error));
    else if (receipt.status === "error") setError(walletError(receipt.error));
  }, [write.error, receipt.status, receipt.error]);

  async function request() {
    setError(null);
    setRequested(null);
    setPhase("signing");
    try {
      const requestId = toHex(crypto.getRandomValues(new Uint8Array(32)));
      const issuedAt = Math.floor(Date.now() / 1000);
      const signature = await signTypedDataAsync({
        domain: { name: "Ahead Offers", version: "1", chainId: net.chain.id },
        types: { OfferRequest: [{ name: "merchant", type: "address" }, { name: "issuedAt", type: "uint64" }, { name: "requestId", type: "bytes32" }] },
        primaryType: "OfferRequest",
        message: { merchant: merchant as Address, issuedAt: BigInt(issuedAt), requestId },
      });
      setPhase("deciding");
      const result = await agent.requestOffer({ merchant, request: { merchant, issuedAt, requestId }, signature });
      setRequested(result);
      void qc.invalidateQueries({ queryKey: ["agent", "decisions"] });
    } catch (err) {
      setError(err instanceof AgentError ? errorCopy(err.code) : walletError(err));
    } finally {
      setPhase("idle");
    }
  }

  function accept() {
    if (!offer?.offer || !offer.signature || !pool) return;
    setError(null);
    const o = offer.offer;
    write.writeContract({
      address: pool,
      abi: aheadPoolAbi,
      functionName: "acceptOffer",
      chainId: net.chain.id,
      args: [
        {
          merchant: o.merchant as Address,
          principal: BigInt(o.principal),
          feeBps: o.feeBps,
          holdbackBps: o.holdbackBps,
          termDays: o.termDays,
          nonce: BigInt(o.nonce),
          expiresAt: BigInt(o.expiresAt),
        },
        offer.signature as Hex,
      ],
    });
  }

  const errorRow = error && (
    <div className={s.error} role="alert">
      <span className={s.hatch} aria-hidden="true" />
      <span className={s.errorWhat}>
        {error} {needsFaucet(error) && <FaucetLink />}
      </span>
    </div>
  );

  // While the agent decides, then its answer with a link to the full decision on /agent.
  const strip = phase === "deciding" ? <DecidingStrip /> : requested ? <DecisionResultStrip result={requested} /> : null;

  if (adv.isPending || current.isPending) return <Panel><Loading heights={[200, 160]} /></Panel>;
  if (adv.isError && !adv.data) return <Panel><RegionError error={adv.error} onRetry={() => adv.refetch()} /></Panel>;

  // An open advance always wins: it's money out that sales are repaying.
  if (open) {
    const decision = decisions.data?.decisions.find((d) => d.offerHash?.toLowerCase() === advance.offerHash.toLowerCase());
    return (
      <div className={s.request}>
        <AdvanceTicket model={ticketFromAdvance(merchant, advance, decision)} />
        {isOwner && pool && <RepayEarly key={`${net.chain.id}:${merchant}:${advance.advanceId}`} merchant={merchant as Address} pool={pool} />}
      </div>
    );
  }

  const offerTicket = offer ? ticketFromOffer(merchant, offer, accepting) : null;
  if (offerTicket) {
    return (
      <div className={s.request}>
        {strip}
        <AdvanceTicket model={offerTicket} onAccept={isOwner && pool ? accept : undefined} />
        {errorRow}
      </div>
    );
  }

  const closedTicket = advance ? ticketFromAdvance(merchant, advance, decisions.data?.decisions.find((d) => d.offerHash?.toLowerCase() === advance.offerHash.toLowerCase())) : null;
  const decline = requested?.decision === "decline" ? requested : null;
  const tier = features.data?.tier ?? null;

  return (
    <div className={s.request}>
      {closedTicket && <AdvanceTicket model={closedTicket} />}
      <Panel index={index} title={closedTicket ? "Next advance" : "Advance"}>
        <div className={s.request}>
          <div className={s.requestRow}>
            <p className={s.teach}>
              {isOwner
                ? tier
                  ? `Your sales reach tier ${tier}. The agent sizes an offer from your last 30 days and signs it; you decide whether to accept.`
                  : "The agent sizes an offer from your last 30 days of sales. Request one to see where you stand."
                : "No advance or open offer for this shop yet."}
            </p>
            {isOwner && (
              <Button glyph="→" busy={requesting} onClick={request}>
                {phase === "signing" ? "Sign the request in your wallet" : phase === "deciding" ? "The agent is deciding…" : "Request offer"}
              </Button>
            )}
          </div>
          {strip}
          {decline && (
            <div className={s.decline} role="status">
              <span className={s.declineStrip} aria-hidden="true" />
              <div>
                <p>{declineCopy(decline.reasons[0] ?? "", features.data?.features ?? null)}</p>
                {decline.rationale && <p className={s.rationale}>{decline.rationale}</p>}
              </div>
            </div>
          )}
          {errorRow}
        </div>
      </Panel>
    </div>
  );
}
