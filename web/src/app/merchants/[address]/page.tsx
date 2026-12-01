import { notFound } from "next/navigation";
import { getAddress, isAddress } from "viem";
import { MerchantView } from "@/components/merchant/MerchantView";

export const metadata = { title: "Merchant" };

/** Any shop's merchant page, read-only unless the connected wallet is the shop's own. */
export default async function Page({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!isAddress(address)) notFound();
  return <MerchantView merchant={getAddress(address)} />;
}
