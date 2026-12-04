import {
  decodeErrorResult, decodeEventLog, encodeAbiParameters, encodeDeployData, encodeFunctionData, keccak256,
  parseAbi, parseAbiItem, toFunctionSelector, zeroAddress, type Address, type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { CHAINS, routerArtifact, type Client, type Fork } from "./anvil.js";
import type { PoolKey, SwapRun } from "./types.js";

const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
]);
const swapEvent = parseAbiItem(
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
);
const SWAP_TOPIC = keccak256(new TextEncoder().encode("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)"));

const errorAbi = parseAbi([
  "error WrappedError(address target, bytes4 selector, bytes reason, bytes details)",
  "error TRANSFER_RESTRICTED()",
  "error NotPoolManager()",
  "error NotImplemented()",
  "error TooLittleReceived(uint256 received, uint256 minOut)",
  "error HookDeltaExceedsSwapAmount()",
  "error Error(string)",
]);

const PM_SELECTORS: Record<string, string> = Object.fromEntries(
  [
    "take(address,address,uint256)", "mint(address,uint256,uint256)", "settle()", "sync(address)", "burn(address,uint256,uint256)",
    "swap((address,address,uint24,int24,address),(bool,int256,uint160),bytes)",
    "modifyLiquidity((address,address,uint24,int24,address),(int24,int24,int256,bytes32),bytes)",
    "donate((address,address,uint24,int24,address),uint256,uint256,bytes)", "unlock(bytes)",
  ].map((s) => [toFunctionSelector(s), s.split("(")[0]]),
);

const poolKeyAbi = [{
  type: "tuple", components: [
    { name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" },
    { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" },
  ],
}] as const;

export function poolId(key: PoolKey): Hex {
  return keccak256(encodeAbiParameters(poolKeyAbi, [key as any]));
}

export async function readSlot0(c: Client, pm: Address, id: Hex) {
  const slot = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [id, 6n]));
  const raw = BigInt((await c.getStorageAt({ address: pm, slot })) ?? "0x0");
  return { sqrtPriceX96: raw & ((1n << 160n) - 1n), lpFee: Number((raw >> 208n) & 0xffffffn) };
}

export function decodeRevert(data?: Hex): string {
  if (!data || data === "0x") return "reverted without data";
  try {
    const e = decodeErrorResult({ abi: errorAbi, data });
    if (e.errorName === "WrappedError") {
      const [target, , reason] = e.args as [Address, Hex, Hex, Hex];
      return `hook ${target} reverted: ${decodeRevert(reason)}`;
    }
    return e.args?.length ? `${e.errorName}(${e.args.map(String).join(",")})` : e.errorName;
  } catch {
    return `revert data ${data.slice(0, 74)}`;
  }
}

// viem's waitForTransactionReceipt watches block numbers, which go backwards after evm_revert
export async function receipt(c: Client, hash: Hex) {
  for (let i = 0; i < 1200; i++) {
    try {
      return await c.getTransactionReceipt({ hash });
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  throw new Error(`no receipt for ${hash}`);
}

const balanceSlotCache = new Map<string, { slot: bigint; vyper: boolean }>();

async function balanceOf(c: Client, token: Address, who: Address) {
  if (token === zeroAddress) return c.getBalance({ address: who });
  return c.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [who] }) as Promise<bigint>;
}

// write an ERC-20 balance directly into storage by finding the mapping slot
export async function dealToken(c: Client, token: Address, who: Address, amount: bigint) {
  if (token === zeroAddress) {
    await c.setBalance({ address: who, value: amount + 10n ** 18n });
    return;
  }
  const tryOne = async (slot: bigint, vyper: boolean) => {
    const key = vyper
      ? keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "address" }], [slot, who]))
      : keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [who, slot]));
    const old = (await c.getStorageAt({ address: token, slot: key })) ?? "0x0";
    await c.setStorageAt({ address: token, index: key, value: ("0x" + amount.toString(16).padStart(64, "0")) as Hex });
    if ((await balanceOf(c, token, who)) === amount) return true;
    await c.setStorageAt({ address: token, index: key, value: ("0x" + BigInt(old).toString(16).padStart(64, "0")) as Hex });
    return false;
  };
  const cached = balanceSlotCache.get(token.toLowerCase());
  if (cached && (await tryOne(cached.slot, cached.vyper))) return;
  for (let s = 0n; s < 40n; s++) {
    for (const vy of [false, true]) {
      if (await tryOne(s, vy)) {
        balanceSlotCache.set(token.toLowerCase(), { slot: s, vyper: vy });
        return;
      }
    }
  }
  throw new Error(`could not find balance slot for ${token}`);
}

export async function freshAccount(c: Client): Promise<Address> {
  const a = privateKeyToAddress(generatePrivateKey());
  await c.impersonateAccount({ address: a });
  // vary the ETH balance so a hook cannot key on a fixed "probe account" balance
  const jitter = BigInt(Math.floor(Math.random() * 9e15));
  await c.setBalance({ address: a, value: 10n ** 19n + jitter });
  return a;
}

export async function ensureRouter(fork: Fork) {
  if (fork.router) return fork.router;
  const c = fork.client;
  const { abi, bytecode } = routerArtifact();
  const deployer = await freshAccount(c);
  const hash = await c.sendTransaction({
    account: deployer, chain: null,
    data: encodeDeployData({ abi, bytecode, args: [CHAINS[fork.chainId].poolManager] }),
  });
  const r = await receipt(c, hash);
  fork.router = r.contractAddress!;
  return fork.router;
}

type CallFrame = { type: string; from: string; to?: string; input?: string; calls?: CallFrame[] };

function walkTrace(frame: CallFrame, hook: string, skip: Set<string>, pm: string, out: SwapRun) {
  const from = frame.from?.toLowerCase();
  const to = frame.to?.toLowerCase() ?? "";
  if (from === hook) {
    const sel = (frame.input ?? "0x").slice(0, 10);
    if (to === pm) out.hookPmCalls.push(PM_SELECTORS[sel] ?? sel);
    else if (!skip.has(to) && BigInt(to || "0x0") > 0x100n) {
      out.externalCalls.push({ from: frame.from as Address, to: frame.to as Address, selector: sel, type: frame.type });
    }
  }
  for (const ch of frame.calls ?? []) walkTrace(ch, hook, skip, pm, out);
}

export async function runSwap(
  fork: Fork, key: PoolKey, zeroForOne: boolean, amountIn: bigint, from: Address,
  opts: { hookData?: Hex; deal?: boolean; trace?: boolean } = {},
): Promise<SwapRun> {
  const c = fork.client;
  const router = await ensureRouter(fork);
  const pm = CHAINS[fork.chainId].poolManager;
  const cin = zeroForOne ? key.currency0 : key.currency1;
  const cout = zeroForOne ? key.currency1 : key.currency0;
  const run: SwapRun = {
    ok: false, paid: 0n, received: 0n, clIn: 0n, clOut: 0n, lpFeePips: null, hookTakeBps: 0, gasUsed: 0n,
    foreignSwaps: [], externalCalls: [], hookPmCalls: [],
  };

  if (opts.deal !== false) {
    const have = await balanceOf(c, cin, from);
    if (have < amountIn) await dealToken(c, cin, from, amountIn + (cin === zeroAddress ? 0n : have));
  }
  if (cin !== zeroAddress) {
    const h = await c.writeContract({ account: from, chain: null, address: cin, abi: erc20, functionName: "approve", args: [router, amountIn] });
    await receipt(c, h);
  }

  const { abi } = routerArtifact();
  const data = encodeFunctionData({
    abi, functionName: "swapExactIn", args: [key, zeroForOne, amountIn, 0n, opts.hookData ?? "0x", from],
  });
  const value = cin === zeroAddress ? amountIn : 0n;

  try {
    await c.call({ account: from, to: router, data, value, gas: 15_000_000n });
  } catch (e: any) {
    // a timeout or dead connection says nothing about the hook, do not turn it into a verdict
    if (e?.walk?.((x: any) => x?.name === "TimeoutError" || x?.name === "HttpRequestError")) throw e;
    const raw = e?.cause?.data ?? e?.data ?? e?.cause?.cause?.data ?? findHex(e);
    run.revertReason = decodeRevert(raw);
    return run;
  }

  const inBefore = await balanceOf(c, cin, from);
  const outBefore = await balanceOf(c, cout, from);
  const hash = await c.sendTransaction({ account: from, chain: null, to: router, data, value, gas: 15_000_000n });
  const r = await receipt(c, hash);
  run.txHash = hash;
  run.gasUsed = r.gasUsed;
  if (r.status !== "success") {
    run.revertReason = "reverted on execution";
    return run;
  }
  run.ok = true;
  const gasCost = cin === zeroAddress ? r.gasUsed * r.effectiveGasPrice : 0n;
  run.paid = inBefore - (await balanceOf(c, cin, from)) - gasCost;
  run.received = (await balanceOf(c, cout, from)) - outBefore + (cout === zeroAddress ? r.gasUsed * r.effectiveGasPrice : 0n);

  const id = poolId(key).toLowerCase();
  for (const log of r.logs) {
    if (log.address.toLowerCase() !== pm.toLowerCase() || log.topics[0] !== SWAP_TOPIC) continue;
    const ev = decodeEventLog({ abi: [swapEvent], data: log.data, topics: log.topics }).args as any;
    if (ev.id.toLowerCase() !== id) continue;
    if (ev.sender.toLowerCase() === router.toLowerCase()) {
      const a0 = ev.amount0 < 0n ? -ev.amount0 : ev.amount0;
      const a1 = ev.amount1 < 0n ? -ev.amount1 : ev.amount1;
      run.clIn = zeroForOne ? a0 : a1;
      run.clOut = zeroForOne ? a1 : a0;
      run.lpFeePips = Number(ev.fee);
    } else {
      run.foreignSwaps.push({ sender: ev.sender, amount0: ev.amount0, amount1: ev.amount1 });
    }
  }

  let inFrac = run.paid > 0n && run.paid > run.clIn ? Number(run.paid - run.clIn) / Number(run.paid) : 0;
  let outFrac = run.clOut > 0n
    ? Math.max(0, Number(run.clOut - run.received) / Number(run.clOut))
    : run.paid > 0n && run.received === 0n ? 1 : 0;
  // custom-curve hooks take the input and pay the output themselves; pool accounting says nothing about the user then
  if (run.received > 0n && run.clIn * 10n < run.paid * 9n && run.clOut === 0n) { inFrac = 0; outFrac = 0; }
  run.hookTakeBps = Math.round((1 - (1 - inFrac) * (1 - outFrac)) * 10_000);

  if (opts.trace !== false && BigInt(key.hooks) !== 0n) {
    try {
      const t = (await c.request({ method: "debug_traceTransaction" as any, params: [hash, { tracer: "callTracer" }] as any })) as CallFrame;
      const skip = new Set([key.currency0.toLowerCase(), key.currency1.toLowerCase()]);
      walkTrace(t, key.hooks.toLowerCase(), skip, pm.toLowerCase(), run);
    } catch {
      // tracing is best-effort; balances above are the ground truth
    }
  }
  return run;
}

function findHex(e: any): Hex | undefined {
  const m = String(e?.details ?? e?.message ?? "").match(/0x[0-9a-fA-F]{8,}/);
  return m?.[0] as Hex | undefined;
}

export async function transferOut(c: Client, token: Address, from: Address, to: Address, amount: bigint) {
  const hash = token === zeroAddress
    ? await c.sendTransaction({ account: from, chain: null, to, value: amount })
    : await c.writeContract({ account: from, chain: null, address: token, abi: erc20, functionName: "transfer", args: [to, amount] });
  const r = await receipt(c, hash);
  return r.status === "success";
}

export async function directCallProbe(c: Client, key: PoolKey, zeroForOne: boolean, amountIn: bigint, fn: "beforeSwap" | "afterSwap") {
  const caller = privateKeyToAddress(generatePrivateKey());
  const abi = parseAbi([
    "function beforeSwap(address,(address,address,uint24,int24,address),(bool,int256,uint160),bytes) returns (bytes4,int256,uint24)",
    "function afterSwap(address,(address,address,uint24,int24,address),(bool,int256,uint160),int256,bytes) returns (bytes4,int128)",
  ]);
  const k = [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks] as const;
  const p = [zeroForOne, -amountIn, zeroForOne ? 4295128740n : 1461446703485210103287273052203988822378723970341n] as const;
  const data = fn === "beforeSwap"
    ? encodeFunctionData({ abi, functionName: "beforeSwap", args: [caller, k as any, p as any, "0x"] })
    : encodeFunctionData({ abi, functionName: "afterSwap", args: [caller, k as any, p as any, 0n, "0x"] });
  try {
    await c.call({ account: caller, to: key.hooks, data });
    return true;
  } catch {
    return false;
  }
}
