"use client";

import type { ReactNode } from "react";
import { useAccount } from "wagmi";
import { CopyButton } from "@/components/ahead/CopyButton";
import { shortAddress } from "@/lib/format";
import { useShopName } from "@/lib/useAgent";
import { ActiveDays } from "./ActiveDays";
import { HealthBadge } from "./HealthBadge";
import { LedgerPanel } from "./LedgerPanel";
import { RepaySimulator } from "./RepaySimulator";
import { RequestsPanel } from "./RequestsPanel";
import s from "./Merchant.module.css";
import { TicketRegion } from "./TicketRegion";
import { TierLadder } from "./TierLadder";

/**
 * The merchant page: ticket and ledger on the left, tier and active days on the right; under 960px they stack
 * as header, ticket, tier, active days, ledger. Anyone can view a shop; only its own wallet can request or
 * accept an offer.
 */
export function MerchantView({ merchant, banner }: { merchant: string; /** Full width under the header (/sell: Open a shop). */ banner?: ReactNode }) {
  const { address } = useAccount();
  const isOwner = Boolean(address && address.toLowerCase() === merchant.toLowerCase());
  const name = useShopName(merchant);

  return (
    <main className={s.page}>
      <header className={s.head}>
        <div className={s.headText}>
          <span className="ah-label">
            Merchant · <span className="ah-case">{shortAddress(merchant)}</span>
          </span>
          <h1 className={`${s.title} ah-display`}>{name ?? (isOwner ? "Your shop" : "A shop on Ahead")}</h1>
        </div>
        <span className={s.headEnd}>
          <CopyButton value={merchant} label="Copy the shop's address" />
          <HealthBadge />
        </span>
      </header>

      {banner}

      <div className={s.cols}>
        <div className={s.col}>
          <div className={s.orderTicket}>
            <TicketRegion merchant={merchant} isOwner={isOwner} index="01" />
          </div>
          <div className={s.orderRequests}>
            <RequestsPanel merchant={merchant} isOwner={isOwner} index="02" />
          </div>
          <div className={s.orderLedger}>
            <LedgerPanel merchant={merchant} index="03" />
          </div>
        </div>
        <div className={s.col}>
          <div className={s.orderTier}>
            <TierLadder merchant={merchant} index="04" />
          </div>
          <div className={s.orderDays}>
            <ActiveDays merchant={merchant} index="05" />
          </div>
          <div className={s.orderSim}>
            <RepaySimulator merchant={merchant} index="06" />
          </div>
        </div>
      </div>
    </main>
  );
}
