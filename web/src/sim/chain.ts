/**
 * A throwaway chain inside the page: an Ethereum VM (Shanghai rules, chain id 44005 like Aevum) that runs the
 * compiled Ahead contracts. Each session owns one. Block time is whatever the session clock says; nothing here
 * reads the wall clock.
 */
import { createBlock } from "@ethereumjs/block";
import { createCustomCommon, Hardfork, Mainnet } from "@ethereumjs/common";
import { bytesToHex, createAddressFromString, hexToBytes } from "@ethereumjs/util";
import { createVM, type VM } from "@ethereumjs/vm";
import { aheadCheckoutAbi, aheadPoolAbi } from "@aevum-kit/aevum";
import {
  decodeErrorResult,
  decodeEventLog,
  decodeFunctionResult,
  encodeDeployData,
  encodeFunctionData,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { mockUsd8Abi } from "./bytecode";

export const SIM_CHAIN_ID = 44005;
const ALL_ABI = [...aheadPoolAbi, ...aheadCheckoutAbi, ...mockUsd8Abi] as Abi;
const GAS = 30_000_000n;

export interface SimLog {
  address: Address;
  event: string;
  args: Record<string, unknown>;
}

export type CallResult =
  | { ok: true; logs: SimLog[]; returnData: Hex }
  | { ok: false; code: string; args: readonly unknown[] };

export class SimChain {
  time: bigint;
  number = 0n;

  private constructor(
    private readonly vm: VM,
    start: bigint,
  ) {
    this.time = start;
  }

  static async create(startTime: bigint): Promise<SimChain> {
    const common = createCustomCommon({ chainId: SIM_CHAIN_ID }, Mainnet, { hardfork: Hardfork.Shanghai });
    return new SimChain(await createVM({ common }), startTime);
  }

  private block() {
    this.number += 1n;
    return createBlock({ header: { number: this.number, timestamp: this.time, gasLimit: GAS } }, { common: this.vm.common });
  }

  async deploy(from: Address, abi: Abi, bytecode: Hex, args: readonly unknown[]): Promise<Address> {
    const r = await this.vm.evm.runCall({
      caller: createAddressFromString(from),
      data: hexToBytes(encodeDeployData({ abi, bytecode, args } as Parameters<typeof encodeDeployData>[0])),
      gasLimit: GAS,
      block: this.block(),
    });
    if (r.execResult.exceptionError || !r.createdAddress) throw new Error(`deploy failed: ${r.execResult.exceptionError?.error}`);
    return r.createdAddress.toString() as Address;
  }

  /** Sends a state-changing call from `from`. A revert is decoded to the contract's custom error name. */
  async send(from: Address, to: Address, abi: Abi, functionName: string, args: readonly unknown[] = []): Promise<CallResult> {
    const r = await this.vm.evm.runCall({
      caller: createAddressFromString(from),
      origin: createAddressFromString(from),
      to: createAddressFromString(to),
      data: hexToBytes(encodeFunctionData({ abi, functionName, args } as Parameters<typeof encodeFunctionData>[0])),
      gasLimit: GAS,
      block: this.block(),
    });
    const ret = bytesToHex(r.execResult.returnValue) as Hex;
    if (r.execResult.exceptionError) return { ok: false, ...decodeError(ret) };
    const logs = (r.execResult.logs ?? []).map(([addr, topics, data]) => {
      const d = decodeEventLog({
        abi: ALL_ABI,
        topics: topics.map((t) => bytesToHex(t)) as [Hex, ...Hex[]],
        data: bytesToHex(data) as Hex,
      });
      return { address: bytesToHex(addr) as Address, event: String(d.eventName), args: (d.args ?? {}) as Record<string, unknown> };
    });
    return { ok: true, logs, returnData: ret };
  }

  /** A view call. Throws on revert (a view that reverts is a simulator bug). */
  async read<T>(to: Address, abi: Abi, functionName: string, args: readonly unknown[] = []): Promise<T> {
    const r = await this.vm.evm.runCall({
      to: createAddressFromString(to),
      data: hexToBytes(encodeFunctionData({ abi, functionName, args } as Parameters<typeof encodeFunctionData>[0])),
      gasLimit: GAS,
      block: createBlock({ header: { number: this.number, timestamp: this.time, gasLimit: GAS } }, { common: this.vm.common }),
      isStatic: true,
    });
    if (r.execResult.exceptionError) throw new Error(`read ${functionName} reverted`);
    return decodeFunctionResult({ abi, functionName, data: bytesToHex(r.execResult.returnValue) as Hex } as Parameters<typeof decodeFunctionResult>[0]) as T;
  }
}

function decodeError(data: Hex): { code: string; args: readonly unknown[] } {
  if (data === "0x") return { code: "Reverted", args: [] };
  try {
    const e = decodeErrorResult({ abi: ALL_ABI, data });
    return { code: e.errorName, args: e.args ?? [] };
  } catch {
    return { code: "Reverted", args: [data] };
  }
}
