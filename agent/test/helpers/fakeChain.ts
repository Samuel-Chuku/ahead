import { aheadCheckoutAbi, aheadPoolAbi, erc20Abi } from "@aevum-kit/aevum";
import {
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  numberToHex,
  type Abi,
  type AbiEvent,
  type Address,
  type Hex,
} from "viem";
import type { ChainReader, LogQuery, RawLog } from "../../src/rpc/client";
import type { Deployment } from "../../src/config";

export const DEP: Deployment = {
  checkout: "0x00000000000000000000000000000000000c4ec0",
  pool: "0x0000000000000000000000000000000000000a00",
  token: "0x00000000000000000000000000000000000070c0",
  deployBlock: 1000n,
};

export const addr = (n: number): Address => numberToHex(n, { size: 20 });
export const BASE_TIME = 1_700_000_000;

function encodeLog(abi: Abi, eventName: string, args: Record<string, unknown>) {
  const ev = abi.find((e) => e.type === "event" && e.name === eventName) as AbiEvent;
  const topics = encodeEventTopics({ abi: [ev], eventName, args } as never) as Hex[];
  const nonIndexed = ev.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(nonIndexed, nonIndexed.map((i) => args[i.name!]));
  return { topics, data };
}

/** An in-memory chain: logs at chosen blocks, a settable head, and a record of every call. */
export class FakeChain implements ChainReader {
  head: bigint;
  /** Seconds per block: block n has time BASE_TIME + n * secondsPerBlock. */
  secondsPerBlock = 1;
  logs: RawLog[] = [];
  getLogsCalls: LogQuery[] = [];
  getBlocksCalls: bigint[][] = [];
  blockNumberCalls = 0;
  private seq = 0;

  constructor(head = 5000n) {
    this.head = head;
  }

  time(n: bigint): number {
    return BASE_TIME + Number(n) * this.secondsPerBlock;
  }

  private push(address: Address, block: bigint, abi: Abi, eventName: string, args: Record<string, unknown>, txHash?: Hex): RawLog {
    const { topics, data } = encodeLog(abi, eventName, args);
    const i = this.seq++;
    const log: RawLog = {
      address,
      topics,
      data,
      blockNumber: block,
      transactionHash: txHash ?? keccak256(numberToHex(i, { size: 32 })),
      logIndex: this.logs.filter((l) => l.blockNumber === block).length,
    };
    this.logs.push(log);
    return log;
  }

  registered(block: bigint, merchant: Address, payout: Address = merchant) {
    return this.push(DEP.checkout, block, aheadCheckoutAbi as Abi, "MerchantRegistered", { merchant, payout });
  }
  payoutChanged(block: bigint, merchant: Address, oldPayout: Address, newPayout: Address) {
    return this.push(DEP.checkout, block, aheadCheckoutAbi as Abi, "PayoutChanged", { merchant, oldPayout, newPayout });
  }
  paid(block: bigint, merchant: Address, payer: Address, amount: bigint, holdback = 0n, orderId?: Hex) {
    return this.push(DEP.checkout, block, aheadCheckoutAbi as Abi, "Paid", {
      merchant,
      orderId: orderId ?? keccak256(numberToHex(this.seq + 1_000_000, { size: 32 })),
      payer,
      amount,
      holdback,
    });
  }
  /** Any AheadPool event, e.g. poolEvent(b, "Delinquent", { advanceId: 1n, merchant }). */
  poolEvent(block: bigint, eventName: string, args: Record<string, unknown>) {
    return this.push(DEP.pool, block, aheadPoolAbi as Abi, eventName, args);
  }
  /**
   * A sale that repays an advance, as the checkout emits it: the pool's Repaid, then Paid, in one transaction.
   * Returns that transaction's hash and the order ID.
   */
  repayingSale(block: bigint, merchant: Address, payer: Address, amount: bigint, holdback: bigint, advanceId: bigint, remaining: bigint) {
    const repaid = this.push(DEP.pool, block, aheadPoolAbi as Abi, "Repaid", { advanceId, amount: holdback, remaining });
    const orderId = keccak256(numberToHex(this.seq + 2_000_000, { size: 32 }));
    this.push(DEP.checkout, block, aheadCheckoutAbi as Abi, "Paid", { merchant, orderId, payer, amount, holdback }, repaid.transactionHash);
    return { txHash: repaid.transactionHash, orderId };
  }
  transfer(block: bigint, from: Address, to: Address, value: bigint) {
    return this.push(DEP.token, block, erc20Abi as Abi, "Transfer", { from, to, value });
  }

  async getBlockNumber(): Promise<bigint> {
    this.blockNumberCalls++;
    return this.head;
  }

  async getLogs(q: LogQuery): Promise<RawLog[]> {
    this.getLogsCalls.push(q);
    const addrs = (Array.isArray(q.address) ? q.address : [q.address]).map((a) => a.toLowerCase());
    return this.logs.filter(
      (l) =>
        addrs.includes(l.address.toLowerCase()) &&
        l.blockNumber >= q.fromBlock &&
        l.blockNumber <= q.toBlock &&
        (!q.topic0 || q.topic0.includes(l.topics[0]!)),
    );
  }

  async getBlocks(numbers: bigint[]) {
    this.getBlocksCalls.push(numbers);
    return numbers.map((n) => ({ number: n, timestamp: this.time(n) }));
  }
}
