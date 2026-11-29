import { aheadCheckoutAbi, aheadPoolAbi, erc20Abi } from "@aevum-kit/aevum";
import { decodeEventLog, toEventSelector, type Abi, type Address, type Hex } from "viem";
import type { RawLog } from "../rpc/client";
import type { Statement } from "../store/Store";

export const TRANSFER_TOPIC: Hex = toEventSelector("Transfer(address,address,uint256)");

export interface AheadContracts {
  checkout: Address;
  pool: Address;
}

export interface DecodedAheadLog {
  contract: "checkout" | "pool";
  event: string;
  args: Record<string, unknown>;
}

const lower = (a: string) => a.toLowerCase();

/** Decodes a log from the checkout or the pool. Logs that match no ABI event are kept as `Unknown`. */
export function decodeAheadLog(log: RawLog, contracts: AheadContracts): DecodedAheadLog {
  const contract = lower(log.address) === lower(contracts.checkout) ? "checkout" : "pool";
  const abi = (contract === "checkout" ? aheadCheckoutAbi : aheadPoolAbi) as Abi;
  try {
    const d = decodeEventLog({ abi, data: log.data, topics: log.topics as [Hex, ...Hex[]], strict: true });
    return { contract, event: d.eventName ?? "Unknown", args: (d.args ?? {}) as Record<string, unknown> };
  } catch {
    return { contract, event: "Unknown", args: { topics: log.topics, data: log.data } };
  }
}

/** JSON with bigints as decimal strings and addresses/hashes lowercased, so stored args are exact. */
export function argsJson(args: Record<string, unknown>): string {
  return JSON.stringify(args, (_k, v) => {
    if (typeof v === "bigint") return v.toString();
    if (typeof v === "string" && v.startsWith("0x")) return v.toLowerCase();
    return v;
  });
}

const key = (log: RawLog) => [lower(log.transactionHash), log.logIndex] as const;

/** Rows for one checkout/pool log: always `ahead_events`, plus `sales` or `merchant_addresses` as fits. */
export function aheadLogStatements(log: RawLog, blockTime: number, contracts: AheadContracts): Statement[] {
  const d = decodeAheadLog(log, contracts);
  const [tx, idx] = key(log);
  const bn = log.blockNumber;
  const out: Statement[] = [
    {
      sql: `INSERT OR IGNORE INTO ahead_events (tx_hash, log_index, block_number, block_time, contract, event, args_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [tx, idx, bn, blockTime, d.contract, d.event, argsJson(d.args)],
    },
  ];
  const a = d.args as { merchant: string; orderId: string; payer: string; payout: string; newPayout: string; amount: bigint; holdback: bigint };
  if (d.contract === "checkout" && d.event === "Paid") {
    out.push({
      sql: `INSERT OR IGNORE INTO sales (merchant, order_id, payer, amount, holdback, block_number, block_time, tx_hash, log_index)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [lower(a.merchant), lower(a.orderId), lower(a.payer), a.amount.toString(), a.holdback.toString(), bn, blockTime, tx, idx],
    });
  } else if (d.contract === "checkout" && d.event === "MerchantRegistered") {
    out.push(merchantAddress(a.merchant, a.merchant, bn), merchantAddress(a.merchant, a.payout, bn));
  } else if (d.contract === "checkout" && d.event === "PayoutChanged") {
    out.push(merchantAddress(a.merchant, a.newPayout, bn));
  }
  return out;
}

function merchantAddress(merchant: string, address: string, fromBlock: bigint): Statement {
  return {
    sql: `INSERT OR IGNORE INTO merchant_addresses (merchant, address, from_block) VALUES (?, ?, ?)`,
    params: [lower(merchant), lower(address), fromBlock],
  };
}

/** The `transfers` row for one tUSD8 Transfer log, or nothing if the log is not a well-formed Transfer. */
export function transferLogStatements(log: RawLog, blockTime: number): Statement[] {
  if (log.topics[0] !== TRANSFER_TOPIC) return [];
  let args: { from: Address; to: Address; value: bigint };
  try {
    args = decodeEventLog({ abi: erc20Abi, eventName: "Transfer", data: log.data, topics: log.topics as [Hex, ...Hex[]] })
      .args as typeof args;
  } catch {
    return [];
  }
  const [tx, idx] = key(log);
  return [
    {
      sql: `INSERT OR IGNORE INTO transfers (tx_hash, log_index, block_number, block_time, from_addr, to_addr, amount)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [tx, idx, log.blockNumber, blockTime, lower(args.from), lower(args.to), args.value.toString()],
    },
  ];
}

export function blockStatement(number: bigint, time: number): Statement {
  return { sql: `INSERT OR IGNORE INTO blocks (number, time) VALUES (?, ?)`, params: [number, time] };
}

export function cursorStatement(stream: string, block: bigint): Statement {
  return {
    sql: `INSERT INTO cursors (stream, block_number) VALUES (?, ?)
          ON CONFLICT (stream) DO UPDATE SET block_number = excluded.block_number`,
    params: [stream, block],
  };
}
