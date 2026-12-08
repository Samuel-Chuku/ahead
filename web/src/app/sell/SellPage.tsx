"use client";

import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useAccount } from "wagmi";
import { Button } from "@/components/ahead/Button";
import { MerchantView } from "@/components/merchant/MerchantView";
import { OpenShop } from "@/components/merchant/OpenShop";
import s from "@/components/merchant/Merchant.module.css";
import { Empty, Panel } from "@/components/merchant/Region";
import { RepaySimulator } from "@/components/merchant/RepaySimulator";

/** Your own shop: the merchant page for the connected wallet, with Request offer and Accept. */
export function SellPage() {
  const { address, isConnected } = useAccount();
  const { openConnectModal } = useConnectModal();
  if (isConnected && address) return <MerchantView merchant={address} banner={<OpenShop merchant={address} />} />;
  return (
    <main className={s.page}>
      <header className={s.headText}>
        <span className="ah-label">Sell</span>
        <h1 className={`${s.title} ah-display`}>Your shop</h1>
      </header>
      <div className={s.sellGrid}>
        <Panel>
          <Empty
            action={
              <Button kind="outline" onClick={openConnectModal}>
                Connect your shop's wallet
              </Button>
            }
          >
            Connect the wallet your shop sells with. Your sales through the Ahead checkout are the history an offer is sized from, and the
            advance is repaid as a share of each sale.
          </Empty>
        </Panel>
        <RepaySimulator />
      </div>
    </main>
  );
}
