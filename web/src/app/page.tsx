import { notFound } from "next/navigation";
import { MerchantView } from "@/components/merchant/MerchantView";
import { DEMO_MERCHANT } from "@/lib/merchant";

/**
 * Until the landing page is built, the home page is the demo shop's merchant page: its live Advance Ticket,
 * ledger, tier and active days (the skill's fallback for the landing).
 */
export default function Home() {
  if (!DEMO_MERCHANT) notFound();
  return <MerchantView merchant={DEMO_MERCHANT} />;
}
