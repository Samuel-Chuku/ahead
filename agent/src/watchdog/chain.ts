import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseAbi,
  parseEventLogs,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

/** The canonical ERC-4337 v0.7 EntryPoint, live on Aevum testnet. */
export const ENTRY_POINT_V07 = "0x0000000071727De22E5E9d8BAf0edAc6f37da032" as Address;

const userOpTuple =
  "(address sender, uint256 nonce, bytes initCode, bytes callData, bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees, bytes paymasterAndData, bytes signature)";

export const entryPointAbi = parseAbi([
  `function handleOps(${userOpTuple}[] ops, address beneficiary)`,
  `function getUserOpHash(${userOpTuple} userOp) view returns (bytes32)`,
  "function getNonce(address sender, uint192 key) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)",
  "error FailedOp(uint256 opIndex, string reason)",
]);

export const aheadAccountAbi = parseAbi([
  "function execute(address target, uint256 value, bytes data)",
  "function root() view returns (address)",
  "function getSession(address key) view returns ((address target, uint48 validAfter, uint48 validUntil, bool revoked, bytes4[] selectors, string label))",
]);

const poolOwnerAbi = parseAbi(["function revokeAgent()", "function pause()", "function unpause()", "function owner() view returns (address)"]);

export interface SessionInfo {
  account: Address;
  owner: Address;
  root: Address;
  key: Address;
  target: Address;
  selectors: Hex[];
  validAfter: number;
  validUntil: number;
  revoked: boolean;
  /** The account's EntryPoint deposit (native wei), which pays for its operations. */
  deposit: bigint;
}

export interface WatchdogChain {
  /** The watchdog's session on the owner account, as the account stores it. */
  session(): Promise<SessionInfo>;
  /**
   * Sends one UserOperation, signed by the session key, that calls `pool.<fn>()` through the owner account, and
   * submits it to the EntryPoint itself (Aevum has no public bundler). Resolves with the transaction hash once the
   * operation succeeded on chain; throws with the EntryPoint's reason if it was refused.
   */
  callThroughSession(fn: "revokeAgent" | "pause"): Promise<Hex>;
  /** Asks the EntryPoint (without sending) whether a session op calling `pool.<fn>()` would be accepted. */
  simulate(fn: "revokeAgent" | "pause" | "unpause"): Promise<{ accepted: boolean; reason: string | null }>;
}

/** The watchdog's chain access: the session key signs UserOperations and, as its own bundler, submits them. */
export function viemWatchdogChain(o: {
  rpcUrl: string;
  chainId: number;
  pool: Address;
  account: Address;
  sessionKey: Hex;
  entryPoint?: Address;
  timeoutMs?: number;
}): WatchdogChain & { key: Address } {
  const ep = o.entryPoint ?? ENTRY_POINT_V07;
  const signer = privateKeyToAccount(o.sessionKey);
  const transport = http(o.rpcUrl, { timeout: o.timeoutMs ?? 15_000, retryCount: 1 });
  const chain = { id: o.chainId, name: "aevum", nativeCurrency: { name: "QDAY", symbol: "QDAY", decimals: 18 }, rpcUrls: { default: { http: [o.rpcUrl] } } };
  const pub = createPublicClient({ chain, transport });
  const wallet = createWalletClient({ chain, transport, account: signer });

  const pack = (hi: bigint, lo: bigint) => `0x${((hi << 128n) | lo).toString(16).padStart(64, "0")}` as Hex;

  async function build(fn: "revokeAgent" | "pause" | "unpause") {
    const callData = encodeFunctionData({
      abi: aheadAccountAbi,
      functionName: "execute",
      args: [o.pool, 0n, encodeFunctionData({ abi: poolOwnerAbi, functionName: fn })],
    });
    const [nonce, gasPrice] = await Promise.all([
      pub.readContract({ address: ep, abi: entryPointAbi, functionName: "getNonce", args: [o.account, 0n] }),
      pub.getGasPrice(),
    ]);
    const op = {
      sender: o.account,
      nonce,
      initCode: "0x" as Hex,
      callData,
      accountGasLimits: pack(150_000n, 150_000n),
      preVerificationGas: 60_000n,
      gasFees: pack(gasPrice, gasPrice),
      paymasterAndData: "0x" as Hex,
      signature: "0x" as Hex,
    };
    const hash = await pub.readContract({ address: ep, abi: entryPointAbi, functionName: "getUserOpHash", args: [op] });
    op.signature = await signer.signMessage({ message: { raw: hash } });
    return { op, gasPrice };
  }

  const reasonOf = (err: unknown) => {
    const m = /AA\d\d[^"'\n)]*/.exec(String((err as Error)?.message ?? err));
    return m ? m[0].trim() : ((err as Error)?.message ?? String(err)).split("\n")[0]!;
  };

  return {
    key: signer.address,
    async session() {
      const [s, root, owner, deposit] = await Promise.all([
        pub.readContract({ address: o.account, abi: aheadAccountAbi, functionName: "getSession", args: [signer.address] }),
        pub.readContract({ address: o.account, abi: aheadAccountAbi, functionName: "root" }),
        pub.readContract({ address: o.pool, abi: poolOwnerAbi, functionName: "owner" }),
        pub.readContract({ address: ep, abi: entryPointAbi, functionName: "balanceOf", args: [o.account] }),
      ]);
      return {
        account: o.account,
        owner,
        root,
        key: signer.address,
        target: s.target,
        selectors: [...s.selectors],
        validAfter: Number(s.validAfter),
        validUntil: Number(s.validUntil),
        revoked: s.revoked,
        deposit,
      };
    },
    async simulate(fn) {
      try {
        const { op } = await build(fn);
        await pub.simulateContract({ address: ep, abi: entryPointAbi, functionName: "handleOps", args: [[op], signer.address], account: signer });
        return { accepted: true, reason: null };
      } catch (err) {
        return { accepted: false, reason: reasonOf(err) };
      }
    },
    async callThroughSession(fn) {
      const { op, gasPrice } = await build(fn);
      let hash: Hex;
      try {
        hash = await wallet.writeContract({ address: ep, abi: entryPointAbi, functionName: "handleOps", args: [[op], signer.address], gasPrice, gas: 600_000n });
      } catch (err) {
        throw new Error(`EntryPoint refused the operation: ${reasonOf(err)}`);
      }
      const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
      const ev = parseEventLogs({ abi: entryPointAbi, logs: receipt.logs, eventName: "UserOperationEvent" })[0];
      if (receipt.status !== "success" || !ev?.args.success) throw new Error(`operation failed on chain (${hash})`);
      return hash;
    },
  };
}
