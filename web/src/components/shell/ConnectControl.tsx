"use client";

import { erc20Abi } from "@aevum-kit/aevum";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { useAccount, useReadContract } from "wagmi";
import { Chip } from "@/components/ahead/Chip";
import { useToken } from "@/components/useToken";
import { back, withUnit } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import s from "./Shell.module.css";

/** The connected wallet's tUSD8 balance on the app's network, refreshed every 15 seconds. */
export function useBalance() {
  const { address } = useAccount();
  const { net } = useNetwork();
  const token = useToken();
  const q = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(address && token.address), refetchInterval: 15_000 },
  });
  return q.data as bigint | undefined;
}

/**
 * Our own wallet control on RainbowKit's ConnectButton.Custom (never its stock button). In the rail the
 * pieces stack to fit 56px; in the top bar they sit in a row.
 *  - Disconnected: a dashed (owed) control holding `0x····` and `Connect`: the address slot, not yet filled.
 *  - Wrong network: the blocked chip `WRONG NETWORK` and the text action `Switch to …`.
 *  - Connected: the short address as a label, the tUSD8 balance under it. Opens the account modal.
 */
export function ConnectControl({ placement }: { placement: "rail" | "bar" }) {
  const { net, select, switchingTo, switchError } = useNetwork();
  const balance = useBalance();
  const rail = placement === "rail";

  return (
    <ConnectButton.Custom>
      {({ account, chain, mounted, openConnectModal, openAccountModal }) => {
        if (!mounted) return <div className={rail ? s.connectRail : s.connectBar} aria-hidden="true" />;

        if (!account || !chain) {
          return (
            <button type="button" className={rail ? s.connectRailButton : s.connectBarButton} onClick={openConnectModal}>
              {/* The address this slot will hold, still owed: dashed, like everything expected but not here yet. */}
              <span className={s.connectSlot} aria-hidden="true">
                0x····
              </span>
              <span>Connect</span>
            </button>
          );
        }

        if (switchingTo) {
          return (
            <div className={rail ? s.connectRail : s.connectBar} role="status">
              <span className={s.connectNote}>Confirm in your wallet</span>
            </div>
          );
        }

        if (chain.id !== net.chain.id) {
          return (
            <div className={rail ? s.connectRail : s.connectBar} role="alert">
              {rail ? (
                // A chip doesn't fit 72px: the same hatch swatch, with the words wrapping under it.
                <span className={s.blockedMark}>
                  <span className={s.hatch} aria-hidden="true" />
                  Wrong network
                </span>
              ) : (
                <Chip variant="blocked">Wrong network</Chip>
              )}
              <button type="button" className={s.textAction} onClick={() => select(net.key)}>
                Switch to {net.label}
              </button>
              {switchError && <span className={s.connectNote}>{switchError}</span>}
            </div>
          );
        }

        // Rail: 0x4B11 over …37c2, since a full short address doesn't fit 56px.
        const [head, tail] = [account.address.slice(0, 6), `…${account.address.slice(-4)}`];
        return (
          <button type="button" className={rail ? s.accountRail : s.accountBar} onClick={openAccountModal} aria-label={`Wallet ${account.address}. Open the wallet menu.`}>
            <span className={s.accountAddress}>
              {rail ? (
                <>
                  <span>{head}</span>
                  <span>{tail}</span>
                </>
              ) : (
                `${head}${tail}`
              )}
            </span>
            <span className={s.accountBalance}>{balance === undefined ? "··· tUSD8" : withUnit(back(balance, "headline"))}</span>
          </button>
        );
      }}
    </ConnectButton.Custom>
  );
}
