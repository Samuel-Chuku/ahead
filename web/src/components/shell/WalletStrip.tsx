"use client";

import { useConnectModal } from "@rainbow-me/rainbowkit";
import Link from "next/link";
import { useAccount } from "wagmi";
import { CopyButton } from "@/components/ahead/CopyButton";
import { ExternalGlyph } from "@/components/ahead/glyphs";
import { back, shortAddress, withUnit } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import { addressUrl } from "@/lib/tx";
import { useShops } from "@/lib/useAgent";
import { merchantName } from "@/lib/merchant";
import { useBalance } from "./ConnectControl";
import s from "./Shell.module.css";

/**
 * A thin strip across the top of every page saying which wallet the site is acting for: its address (copy and
 * explorer link), the network, its tUSD8 balance, and what it is here (a shop on the checkout, with a link to its
 * page), plus where its own purchases are. Disconnected, it says reading needs no wallet and offers Connect.
 */
export function WalletStrip() {
  const { address, chainId } = useAccount();
  const { net, select } = useNetwork();
  const balance = useBalance();
  const shops = useShops();
  const { openConnectModal } = useConnectModal();

  if (!address) {
    return (
      <div className={s.stripWrap}>
        <div className={s.strip} role="region" aria-label="Wallet">
          <span className={s.stripSlot} aria-hidden="true">
            0x····
          </span>
          <span className={s.stripText}>No wallet connected. Everything here reads without one; connect to buy, open a shop or lend.</span>
          <button type="button" className={s.stripAction} onClick={openConnectModal}>
            Connect
          </button>
        </div>
      </div>
    );
  }

  const a = address.toLowerCase();
  const shop = shops.data?.merchants.find((m) => m.address === a);
  const shopName = merchantName(address) ?? shop?.name ?? null;
  const url = addressUrl(net.chain.id, address);
  const wrong = chainId !== net.chain.id;

  return (
    <div className={s.stripWrap}>
      <div className={s.strip} role="region" aria-label="Connected wallet">
        <span className={s.stripDot} aria-hidden="true" />
        <span className="ah-label">Connected</span>
        <span className={s.stripAddr} title={address}>
          {shortAddress(address)}
          <CopyButton value={address} label="Copy your wallet address" />
          {url && (
            <a href={url} target="_blank" rel="noreferrer" className={s.stripLink} title="Your wallet on the explorer">
              <ExternalGlyph />
              <span className="ah-sr">Your wallet on the explorer (opens in a new tab)</span>
            </a>
          )}
        </span>
        <span className={s.stripSep} aria-hidden="true">
          ·
        </span>
        {wrong ? (
          <button type="button" className={s.stripAction} onClick={() => select(net.key)}>
            Wrong network · switch to {net.label}
          </button>
        ) : (
          <span className="ah-label">{net.label}</span>
        )}
        <span className={s.stripSep} aria-hidden="true">
          ·
        </span>
        <span className={s.stripBalance}>{balance === undefined ? "··· tUSD8" : withUnit(back(balance, "headline"))}</span>
        <span className={s.stripSpacer} />
        {shop || shopName ? (
          <Link href={`/merchants/${address}`} className={s.stripAction}>
            Shop · {shopName ?? `Unnamed · ${shortAddress(address)}`} →
          </Link>
        ) : null}
        <Link href="/shop#purchases" className={s.stripAction}>
          Your purchases →
        </Link>
      </div>
    </div>
  );
}
