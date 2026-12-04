import { spawn, type ChildProcess } from "node:child_process";
import { createTestClient, http, publicActions, walletActions, type Address } from "viem";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const CHAINS: Record<number, { name: string; poolManager: Address; weth: Address; v3Quoter: Address; rpc: () => string }> = {
  11155111: {
    name: "sepolia",
    poolManager: "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543",
    weth: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
    v3Quoter: "0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3",
    rpc: () => process.env.SEPOLIA_RPC_URL ?? `https://eth-sepolia.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY}`,
  },
  1: {
    name: "mainnet",
    poolManager: "0x000000000004444c5dc75cB358380D2e3dE08A90",
    weth: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
    v3Quoter: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
    rpc: () => process.env.MAINNET_RPC_URL ?? `https://eth-mainnet.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY}`,
  },
};

export function makeClient(url: string) {
  return createTestClient({ mode: "anvil", pollingInterval: 50, transport: http(url, { timeout: Number(process.env.HG_RPC_TIMEOUT_MS ?? 180_000), retryCount: 0 }) })
    .extend(publicActions)
    .extend(walletActions);
}
export type Client = ReturnType<typeof makeClient>;

let artifact: { abi: any; bytecode: `0x${string}` } | null = null;
export function routerArtifact() {
  if (artifact) return artifact;
  // exported from contracts/out so the API image does not need forge
  const j = JSON.parse(readFileSync(path.join(ROOT, "engine/artifacts/HGRouter.json"), "utf8"));
  return (artifact = { abi: j.abi, bytecode: j.bytecode as `0x${string}` });
}

export class Fork {
  proc?: ChildProcess;
  client: Client;
  router?: Address;
  lastReset = 0;
  alive = false;
  starting?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(public chainId: number, public port: number) {
    this.client = makeClient(`http://127.0.0.1:${port}`);
  }

  async start() {
    if (this.starting) return this.starting;
    this.starting = this.spawnAnvil().finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private async spawnAnvil() {
    // an orphaned anvil from a previous run may still hold the port; reuse it instead of failing to bind
    if (await this.ping()) {
      this.lastReset = Date.now();
      return;
    }
    const bin = process.env.ANVIL_BIN ?? "anvil";
    this.proc = spawn(bin, ["--fork-url", CHAINS[this.chainId].rpc(), "--port", String(this.port), "--silent",
      "--chain-id", String(this.chainId), "--retries", "10", "--compute-units-per-second", "1000"], { stdio: "ignore" });
    const proc = this.proc;
    proc.on("exit", () => { if (this.proc === proc) this.alive = false; });
    for (let i = 0; i < 300; i++) {
      try {
        await this.client.getBlockNumber();
        this.lastReset = Date.now();
        this.alive = true;
        this.router = undefined;
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    proc.kill();
    throw new Error("anvil did not start");
  }

  private async ping() {
    try {
      await this.client.getBlockNumber();
      this.alive = true;
      return true;
    } catch {
      this.alive = false;
      return false;
    }
  }

  // keep the fork near the chain head so new pools are visible; restart anvil if it died
  async refresh(maxAgeMs = Number(process.env.HG_FORK_MAX_AGE_MS ?? 600_000)) {
    if (!(await this.ping())) {
      this.proc?.kill();
      await this.start();
      if (!this.alive) throw new Error("anvil is not responding");
      return;
    }
    if (Date.now() - this.lastReset < maxAgeMs && this.router) return;
    await this.client.request({ method: "anvil_reset" as any, params: [{ forking: { jsonRpcUrl: CHAINS[this.chainId].rpc() } }] as any });
    await this.client.getBlockNumber();
    this.lastReset = Date.now();
    this.router = undefined;
  }

  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  stop() {
    this.proc?.kill();
  }
}

const forks = new Map<number, Fork>();
let nextPort = Number(process.env.HG_ANVIL_BASE_PORT ?? 8711);

export async function getFork(chainId: number) {
  if (!CHAINS[chainId]) throw new Error(`unsupported chainId ${chainId}`);
  let f = forks.get(chainId);
  if (!f) {
    f = new Fork(chainId, nextPort++);
    forks.set(chainId, f);
  }
  if (!f.alive) await f.start();
  return f;
}

export function stopAll() {
  for (const f of forks.values()) f.stop();
}
