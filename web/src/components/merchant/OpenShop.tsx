"use client";

import { aheadCheckoutAbi } from "@aevum-kit/aevum";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { BaseError, UserRejectedRequestError, type Address } from "viem";
import { useReadContract, useSignTypedData, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { Button } from "@/components/ahead/Button";
import { Chip } from "@/components/ahead/Chip";
import { FaucetLink, needsFaucet } from "@/components/ahead/FaucetLink";
import { TxRef } from "@/components/ahead/TxRef";
import { agent, AgentError, SHOP_CATEGORIES } from "@/lib/agent";
import { errorCopy, merchantName } from "@/lib/merchant";
import { useNetwork } from "@/lib/network";
import { useShops } from "@/lib/useAgent";
import s from "./OpenShop.module.css";
import { Panel } from "./Region";

/** The agent's name rule, checked here first so the shop hears it before signing: 2 to 32 letters, digits, spaces, & ' . - */
function nameProblem(name: string): string | null {
  const n = name.trim();
  if (n.length < 2) return "At least 2 characters.";
  if (n.length > 32) return "At most 32 characters.";
  if (/\s{2,}/.test(n)) return "One space between words.";
  if (!/^[\p{L}\p{N}&'.\- ]+$/u.test(n)) return "Letters, digits, spaces and & ' . - only.";
  return null;
}

const PROFILE_ERRORS: Record<string, string> = {
  name_taken: "That name is taken by another shop. Pick another.",
  invalid_name: "The agent didn't accept that name: 2 to 32 letters, digits, spaces and & ' . - only.",
  invalid_category: "Pick a category from the list.",
  not_registered: "The agent hasn't seen your registration yet. Wait a few seconds and save again.",
  request_expired: "The signature took too long. Save again.",
  rate_limited: "Too many name changes this hour. Try again later.",
};

function walletError(err: unknown): string {
  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof UserRejectedRequestError)) return errorCopy("user_rejected");
    if (/insufficient funds/i.test(err.message)) return "Not enough tQDAY for gas. Registering is one transaction; get a little tQDAY from the faucet.";
    return err.shortMessage;
  }
  return err instanceof Error ? err.message : "The wallet call failed. Try again.";
}

/**
 * "Open a shop": 1. register this wallet on the checkout (one
 * transaction, paid out to itself), 2. name the shop (a signature, no gas). Shows only the steps still to do;
 * renders nothing for a demo shop or a shop that is registered and named.
 */
export function OpenShop({ merchant }: { merchant: Address }) {
  const { net } = useNetwork();
  const qc = useQueryClient();
  const shops = useShops();
  const reg = useReadContract({
    address: net.checkout,
    abi: aheadCheckoutAbi,
    functionName: "isRegistered",
    args: [merchant],
    chainId: net.chain.id,
    query: { enabled: Boolean(net.checkout), refetchInterval: 10_000 },
  });
  const write = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash: write.data, chainId: net.chain.id, query: { enabled: Boolean(write.data) } });
  const { signTypedDataAsync } = useSignTypedData();

  const nameId = useId();
  const catId = useId();
  const [name, setName] = useState("");
  const [category, setCategory] = useState<string>(SHOP_CATEGORIES[0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const entry = shops.data?.merchants.find((m) => m.address === merchant.toLowerCase());
  const registered = reg.data === true || receipt.status === "success";
  const indexed = Boolean(entry);
  const named = Boolean(entry?.name);

  // Once the registration lands, re-read the chain and the directory so step 2 opens as soon as the agent sees it.
  useEffect(() => {
    if (receipt.status !== "success") return;
    void reg.refetch();
    void qc.invalidateQueries({ queryKey: ["agent", "shops"] });
  }, [receipt.status, reg, qc]);
  useEffect(() => {
    if (write.error) setError(walletError(write.error));
  }, [write.error]);

  if (merchantName(merchant) || !net.checkout || reg.isPending) return null;
  if (registered && named) return null;

  function register() {
    setError(null);
    write.writeContract({ address: net.checkout!, abi: aheadCheckoutAbi, functionName: "registerMerchant", args: [merchant], chainId: net.chain.id });
  }

  async function save() {
    const problem = nameProblem(name);
    if (problem) return setError(problem);
    setError(null);
    setSaving(true);
    try {
      const profile = { merchant, name: name.trim(), category, issuedAt: Math.floor(Date.now() / 1000) };
      const signature = await signTypedDataAsync({
        domain: { name: "Ahead Shops", version: "1", chainId: net.chain.id },
        types: {
          ShopProfile: [
            { name: "merchant", type: "address" },
            { name: "name", type: "string" },
            { name: "category", type: "string" },
            { name: "issuedAt", type: "uint64" },
          ],
        },
        primaryType: "ShopProfile",
        message: { ...profile, issuedAt: BigInt(profile.issuedAt) },
      });
      await agent.saveProfile(merchant, { profile, signature });
      await qc.invalidateQueries({ queryKey: ["agent", "shops"] });
    } catch (err) {
      setError(err instanceof AgentError ? (PROFILE_ERRORS[err.code] ?? errorCopy(err.code)) : walletError(err));
    } finally {
      setSaving(false);
    }
  }

  const registering = write.isPending || (Boolean(write.data) && receipt.status === "pending");

  return (
    <Panel title="Open a shop" right="Two steps · then sell through the checkout">
      <ol className={s.steps}>
        <li className={s.step} data-done={registered || undefined}>
          <span className={`${s.num} ah-display`}>1</span>
          <div className={s.body}>
            <span className={s.what}>Register this wallet on the Ahead checkout</span>
            <span className={s.teach}>
              One transaction, a little tQDAY for gas (<FaucetLink>free from the QDay faucet</FaucetLink>). Sales to this wallet then build its history.
            </span>
            {registered ? (
              <span className={s.done}>
                <Chip>Registered</Chip>
                {write.data && <TxRef hash={write.data} />}
              </span>
            ) : (
              <Button glyph="→" busy={registering} onClick={register}>
                {registering ? "Registering… waiting for block" : "Register"}
              </Button>
            )}
          </div>
        </li>
        <li className={s.step} data-done={named || undefined} data-off={!registered || undefined}>
          <span className={`${s.num} ah-display`}>2</span>
          <div className={s.body}>
            <span className={s.what}>Name your shop</span>
            <span className={s.teach}>A signature, no gas. Buyers see it on the Buy and Shops pages.</span>
            <div className={s.form}>
              <label className={s.field} htmlFor={nameId}>
                <span className="ah-label">Shop name</span>
                <input
                  id={nameId}
                  className={s.input}
                  value={name}
                  maxLength={32}
                  placeholder="Ada's Kitchen"
                  disabled={!registered}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className={s.field} htmlFor={catId}>
                <span className="ah-label">Sells</span>
                <select id={catId} className={s.input} value={category} disabled={!registered} onChange={(e) => setCategory(e.target.value)}>
                  {SHOP_CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
            </div>
            <Button glyph="→" busy={saving} disabled={!registered || !indexed || saving} onClick={save}>
              {saving ? "Sign in your wallet…" : registered && !indexed ? "Waiting for the agent to see it…" : "Sign and save"}
            </Button>
          </div>
        </li>
      </ol>
      {error && (
        <div className={s.error} role="alert">
          <span className={s.hatch} aria-hidden="true" />
          <span>
            {error} {needsFaucet(error) && <FaucetLink />}
          </span>
        </div>
      )}
    </Panel>
  );
}
