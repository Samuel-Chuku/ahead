// pnpm --filter agent demo:request-offer --merchant good|wash [--agent <url>]
// Asks the agent for an offer as a demo merchant, the way the web app's "Request offer" does: the merchant signs an
// EIP-712 OfferRequest (no transaction, no gas) and the signature goes to POST /offers. The agent decides and logs
// the decision, offer or decline, in its public decision log. Default agent: the live one.
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { offerRequestTypedData } from "../api/auth";
import { AEVUM_CHAIN_ID, cli, UsageError } from "./lib/common";
import { loadWallets } from "./lib/wallets";

cli(async () => {
  const { values } = parseArgs({
    options: {
      merchant: { type: "string" },
      agent: { type: "string", default: "https://api.ahead.samu3l.online" },
    },
  });
  if (values.merchant !== "good" && values.merchant !== "wash") throw new UsageError("--merchant must be good or wash");
  const agentUrl = values.agent!.replace(/\/+$/, "");

  const wallet = loadWallets().wallets[values.merchant === "good" ? "merchant-good" : "merchant-wash"];
  const account = privateKeyToAccount(wallet.privateKey as `0x${string}`);
  const request = { merchant: account.address, issuedAt: BigInt(Math.floor(Date.now() / 1000)), requestId: toHex(randomBytes(32)) };
  const signature = await account.signTypedData(offerRequestTypedData(AEVUM_CHAIN_ID, request));

  console.log(`asking ${agentUrl} for an offer as ${account.address} (merchant-${values.merchant})`);
  const res = await fetch(`${agentUrl}/offers`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      merchant: account.address,
      request: { merchant: request.merchant, issuedAt: Number(request.issuedAt), requestId: request.requestId },
      signature,
    }),
  });
  const body = await res.json().catch(() => null);
  console.log(`HTTP ${res.status}`);
  console.log(JSON.stringify(body, null, 2));
  if (!res.ok) process.exitCode = 1;
});
