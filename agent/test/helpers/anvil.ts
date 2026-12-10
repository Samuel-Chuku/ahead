import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, openSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getAddress, type Address } from "viem";

export const AGENT_DIR = resolve(import.meta.dirname, "../..");
export const REPO_DIR = resolve(AGENT_DIR, "..");

export function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.unref();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => res(port));
    });
  });
}

export interface Anvil {
  url: string;
  port: number;
  stop(): Promise<void>;
}

async function rpc(url: string, method: string, params: unknown[] = []): Promise<unknown> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = (await r.json()) as { result?: unknown; error?: { message: string } };
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
export { rpc };

/**
 * anvil arguments for a fork of `rpcUrl`, a few blocks behind its head: Aevum's public RPC is several nodes, and
 * one that hasn't reached the newest block yet refuses to fork from it.
 */
export async function forkArgs(rpcUrl: string, chainId: number): Promise<string[]> {
  const head = Number(await rpc(rpcUrl, "eth_blockNumber"));
  return ["--fork-url", rpcUrl, "--fork-block-number", String(head - 20), "--chain-id", String(chainId)];
}

/** Starts anvil (Shanghai) on a free port with extra args, and waits until it answers. */
export async function startAnvil(extra: string[] = [], readyTimeoutMs = 180_000): Promise<Anvil> {
  const port = await freePort();
  // anvil logs to a file, not a pipe: a pipe nobody drains (e.g. while a test blocks) can fill and stall anvil.
  const logPath = join(mkdtempSync(join(tmpdir(), "ahead-anvil-")), "anvil.log");
  const logFd = openSync(logPath, "a");
  const child: ChildProcess = spawn("anvil", ["--hardfork", "shanghai", "--port", String(port), "--silent", ...extra], {
    stdio: ["ignore", logFd, logFd],
  });
  const stderr = () => readFileSync(logPath, "utf8").slice(-2000);
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + readyTimeoutMs;
  for (;;) {
    try {
      await rpc(url, "eth_chainId");
      break;
    } catch {
      if (child.exitCode !== null || Date.now() > deadline) {
        child.kill();
        throw new Error(`anvil did not start: ${stderr()}`);
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return {
    url,
    port,
    stop: () =>
      new Promise((r) => {
        if (child.exitCode !== null) return r();
        child.once("exit", () => r());
        child.kill("SIGTERM");
      }),
  };
}

export interface DeployOut {
  token: Address;
  pool: Address;
  checkout: Address;
  deployBlock: bigint;
}

/** Runs a Makefile target from the repo root (the Phase 1 deploy) and parses the addresses it prints. */
export function makeDeploy(target: "deploy-local" | "deploy-fork", vars: Record<string, string>, timeoutMs = 900_000): Promise<DeployOut> {
  return new Promise((res, rej) => {
    const c = spawn("make", [target, ...Object.entries(vars).map(([k, v]) => `${k}=${v}`)], { cwd: REPO_DIR, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => c.kill("SIGTERM"), timeoutMs);
    c.on("exit", (status) => {
      clearTimeout(timer);
      if (status !== 0) return rej(new Error(`make ${target} failed (${status}):\n${stdout}\n${stderr}`));
      const pick = (label: string) => {
        const m = stdout.match(new RegExp(`^\\s*${label}\\s+(\\S+)\\s*$`, "m"));
        if (!m) throw new Error(`no "${label}" in deploy output:\n${stdout}`);
        return m[1]!;
      };
      try {
        res({
          token: getAddress(pick("token")),
          pool: getAddress(pick("AheadPool")),
          checkout: getAddress(pick("AheadCheckout")),
          deployBlock: BigInt(pick("deployBlock")),
        });
      } catch (e) {
        rej(e);
      }
    });
  });
}

export interface DemoRun {
  status: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

/** Runs a demo CLI (src/demo/<name>.ts) as a child process, the way `pnpm demo:<name>` does. */
export function demo(name: string, args: string[], env: Record<string, string>): Promise<DemoRun> {
  const t0 = Date.now();
  return new Promise((res) => {
    const c = spawn("pnpm", ["exec", "tsx", `src/demo/${name}.ts`, ...args], { cwd: AGENT_DIR, env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("exit", (status) => res({ status, stdout, stderr, ms: Date.now() - t0 }));
  });
}

/** demo() that throws on a non-zero exit. */
export async function demoOk(name: string, args: string[], env: Record<string, string>): Promise<DemoRun> {
  const r = await demo(name, args, env);
  if (r.status !== 0) throw new Error(`demo:${name} ${args.join(" ")} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r;
}

export function tmpWalletPath(): string {
  return join(mkdtempSync(join(tmpdir(), "ahead-wallets-")), "demo-wallets.json");
}

/** Parses "made N, skipped M, failed K" from demo:sales output. */
export function salesSummary(stdout: string): { made: number; skipped: number; failed: number } {
  const m = stdout.match(/made (\d+), skipped (\d+), failed (\d+)/);
  if (!m) throw new Error(`no summary in:\n${stdout}`);
  return { made: Number(m[1]), skipped: Number(m[2]), failed: Number(m[3]) };
}
