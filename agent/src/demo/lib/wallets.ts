import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

/** The demo wallet set from design doc Section 18. `deployer` is Samuel's own keystore, not generated. */
export const WALLET_NAMES = [
  "lender",
  "treasury",
  "buyer-1",
  "buyer-2",
  "buyer-3",
  "buyer-4",
  "buyer-5",
  "buyer-6",
  "merchant-good",
  "merchant-wash",
  "wash-buyer-1",
  "wash-buyer-2",
  "relayer",
  "agent",
] as const;
export type WalletName = (typeof WALLET_NAMES)[number];

export const GOOD_BUYERS: WalletName[] = ["buyer-1", "buyer-2", "buyer-3", "buyer-4", "buyer-5", "buyer-6"];
export const WASH_BUYERS: WalletName[] = ["wash-buyer-1", "wash-buyer-2"];

export interface WalletFile {
  version: 1;
  createdAt: string;
  wallets: Record<WalletName, { address: Address; privateKey: string }>;
}

/** AHEAD_WALLETS, or ~/.ahead/demo-wallets.json. */
export function walletPath(): string {
  const p = process.env.AHEAD_WALLETS?.trim();
  if (!p) return join(homedir(), ".ahead", "demo-wallets.json");
  return resolve(p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);
}

/** Refuses a path inside a git checkout, so keys can never be committed by accident. */
function assertOutsideRepo(path: string): void {
  for (let d = dirname(path); ; d = dirname(d)) {
    try {
      statSync(join(d, ".git"));
      throw new Error(`refusing to keep wallet keys inside a git repository (${d}). Set AHEAD_WALLETS outside it.`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (dirname(d) === d) return;
  }
}

/** Generates the set and writes it with mode 600. Never overwrites. Returns addresses only. */
export function createWallets(path = walletPath()): Record<WalletName, Address> {
  assertOutsideRepo(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const wallets = {} as WalletFile["wallets"];
  for (const name of WALLET_NAMES) {
    const privateKey = generatePrivateKey();
    wallets[name] = { address: privateKeyToAccount(privateKey).address, privateKey };
  }
  const file: WalletFile = { version: 1, createdAt: new Date().toISOString(), wallets };
  try {
    // "wx": fail if the file exists, atomically.
    writeFileSync(path, JSON.stringify(file, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`${path} already exists; refusing to overwrite it. Move it away first if you really want new wallets.`);
    }
    throw e;
  }
  return Object.fromEntries(WALLET_NAMES.map((n) => [n, wallets[n].address])) as Record<WalletName, Address>;
}

/** Reads the wallet file. Refuses one that group or others can read. */
export function loadWallets(path = walletPath()): WalletFile {
  let st;
  try {
    st = statSync(path);
  } catch {
    throw new Error(`no wallet file at ${path}. Run: pnpm --filter agent demo:wallets`);
  }
  if ((st.mode & 0o077) !== 0) {
    throw new Error(`${path} is readable by other users (mode ${(st.mode & 0o777).toString(8)}). Run: chmod 600 ${path}`);
  }
  const file = JSON.parse(readFileSync(path, "utf8")) as WalletFile;
  if (file.version !== 1 || !file.wallets) throw new Error(`${path} is not an Ahead wallet file`);
  return file;
}
