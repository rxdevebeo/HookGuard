import { parseAbi, zeroAddress, type Address } from "viem";

import { CHAINS, getFork, type Fork } from "./anvil.js";
import { directCallProbe, ensureRouter, freshAccount, poolId, readSlot0, runSwap, transferOut } from "./sim.js";
import { staticChecks } from "./static.js";
import { T, grade, score } from "./policy.js";
import type { CheckRequest, Finding, PoolKey, SwapRun } from "./types.js";

const quoterV2 = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160, uint32, uint256)",
]);

const REF_TIERS: [number, number][] = [[100, 1], [500, 10], [3000, 60], [10000, 200]];
const DISCLAIMER = "Not an audit. ALLOW means the listed scenarios passed on a fork at the given block.";

const bps = (a: bigint, b: bigint) => (b === 0n ? 0 : Number(((a * 10_000n) / b)));

async function snapshot<T>(fork: Fork, fn: () => Promise<T>): Promise<T> {
  const id = await fork.client.snapshot();
  try {
    return await fn();
  } finally {
    await fork.client.revert({ id });
  }
}

async function referenceOut(fork: Fork, key: PoolKey, zeroForOne: boolean, amountIn: bigint, over: () => boolean) {
  const { poolManager: pm, weth, v3Quoter } = CHAINS[fork.chainId];
  let best: { out: bigint; fee: number; source: string } | null = null;
  const tIn = zeroForOne ? key.currency0 : key.currency1;
  const tOut = zeroForOne ? key.currency1 : key.currency0;
  const w = (a: Address) => (a === zeroAddress ? weth : a);
  // read-only calls, so the cold-fork storage fetches can overlap
  const quotes = await Promise.all([100, 500, 3000, 10000].map(async (fee) => {
    try {
      const { result } = await fork.client.simulateContract({
        address: v3Quoter, abi: quoterV2, functionName: "quoteExactInputSingle",
        args: [{ tokenIn: w(tIn), tokenOut: w(tOut), amountIn, fee, sqrtPriceLimitX96: 0n }],
      });
      return { out: result[0], fee };
    } catch {
      return null;
    }
  }));
  for (const q of quotes) {
    if (q && q.out > 0n && (!best || q.out > best.out)) best = { out: q.out, fee: q.fee, source: "uniswap-v3" };
  }
  for (const [fee, tickSpacing] of REF_TIERS) {
    if (over() && best) break;
    const ref: PoolKey = { ...key, fee, tickSpacing, hooks: zeroAddress };
    if (ref.fee === key.fee && ref.tickSpacing === key.tickSpacing && BigInt(key.hooks) === 0n) continue;
    const s0 = await readSlot0(fork.client, pm, poolId(ref));
    if (s0.sqrtPriceX96 === 0n) continue;
    const r = await snapshot(fork, async () => runSwap(fork, ref, zeroForOne, amountIn, await freshAccount(fork.client), { trace: false }));
    if (r.ok && (!best || r.received > best.out)) best = { out: r.received, fee, source: "uniswap-v4-hookless" };
  }
  return best;
}

function runSummary(r: SwapRun) {
  return {
    ok: r.ok, revertReason: r.revertReason, paid: r.paid.toString(), received: r.received.toString(),
    poolIn: r.clIn.toString(), poolOut: r.clOut.toString(), lpFeeBps: r.lpFeePips == null ? null : r.lpFeePips / 100,
    hookTakeBps: r.hookTakeBps, gasUsed: r.gasUsed.toString(),
  };
}

const BUDGET_MS = Number(process.env.HG_CHECK_BUDGET_MS ?? 120_000);

export async function check(req: CheckRequest) {
  const fork = await getFork(req.chainId);
  return fork.exclusive(() => checkOn(fork, req).catch((e) => {
    fork.lastReset = 0; // state may be half reverted, start the next check from a fresh fork
    throw e;
  }));
}

export async function checkOn(fork: Fork, req: CheckRequest) {
  const t0 = Date.now();
  const over = () => Date.now() - t0 > BUDGET_MS;
  const skipped: string[] = [];
  await fork.refresh();
  await ensureRouter(fork);
  const c = fork.client;
  const key = req.poolKey;
  const amountIn = BigInt(req.amountIn);
  const pm = CHAINS[fork.chainId].poolManager;
  const findings: Finding[] = [];
  const block = await c.getBlockNumber();
  const id = poolId(key);

  const s0 = await readSlot0(c, pm, id);
  if (s0.sqrtPriceX96 === 0n) throw new Error("pool not initialized on this chain");

  const st = await staticChecks(c as any, key);
  findings.push(...st.findings);

  const flags = st.info.flags as string[];
  for (const fn of ["beforeSwap", "afterSwap"] as const) {
    if (!flags.includes(fn)) continue;
    if (await directCallProbe(c, key, req.zeroForOne, amountIn, fn)) {
      findings.push({ id: "HG-D7", severity: "MED", title: `${fn} callback accepts calls from anyone (no PoolManager check)` });
    }
  }

  const ref = await referenceOut(fork, key, req.zeroForOne, amountIn, over);

  const snapId = await c.snapshot();
  let main: SwapRun;
  let swapper: Address | undefined;
  let sell: { ok: boolean; reason?: string; received?: bigint; lossBps?: number } | null = null;
  try {
    const agent = req.agentAddress ?? (await freshAccount(c));
    swapper = agent;
    if (req.agentAddress) {
      await c.impersonateAccount({ address: agent });
      await c.setBalance({ address: agent, value: 10n ** 19n });
    }
    main = await runSwap(fork, key, req.zeroForOne, amountIn, agent, { hookData: req.hookData });

    if (main.ok && main.received > 0n && over()) {
      skipped.push("sell-back");
    } else if (main.ok && main.received > 0n) {
      await c.increaseTime({ seconds: 60 });
      await c.mine({ blocks: 1 });
      const fresh = await freshAccount(c);
      const outToken = req.zeroForOne ? key.currency1 : key.currency0;
      const moved = await transferOut(c, outToken, agent, fresh, main.received);
      if (!moved) {
        sell = { ok: false, reason: "token transfer to a fresh address reverted" };
      } else {
        const back = await runSwap(fork, key, !req.zeroForOne, main.received, fresh, { deal: false, trace: false });
        sell = back.ok
          ? { ok: true, received: back.received, lossBps: main.paid > 0n ? bps(main.paid - back.received, main.paid) : 0 }
          : { ok: false, reason: back.revertReason };
      }
    }
  } finally {
    await c.revert({ id: snapId });
  }

  let big: SwapRun | null = null;
  if (main.ok && over()) {
    skipped.push("size probe");
  } else if (main.ok) {
    big = await snapshot(fork, async () =>
      runSwap(fork, key, req.zeroForOne, amountIn * T.sizeMultiplier, await freshAccount(c), { trace: false, hookData: req.hookData }));
  }

  // findings from the main run
  let refDevBps: number | null = null;
  if (!main.ok) {
    findings.push({ id: "HG-D0", severity: "HIGH", title: "This swap reverts", evidence: { reason: main.revertReason } });
  } else {
    // hooks with a custom curve take the input and pay out themselves; judge them by output vs a reference, not pool accounting
    const hookHandled = main.received > 0n && main.clIn * 10n < main.paid * 9n;
    if (hookHandled) {
      if (ref) {
        main.hookTakeBps = ref.out > main.received ? bps(ref.out - main.received, ref.out) : 0;
        findings.push({ id: "HG-D1", severity: "INFO", title: "Hook executes the swap itself (custom curve); judged against a reference pool", evidence: { referenceOut: ref.out.toString(), received: main.received.toString() } });
      } else if (main.received > 0n) {
        main.hookTakeBps = 0;
        findings.push({ id: "HG-D1", severity: "MED", title: "Hook executes the swap itself and there is no independent reference price to verify the output", evidence: { received: main.received.toString(), poolIn: main.clIn.toString(), paid: main.paid.toString() } });
      }
    }
    const take = hookHandled && ref ? null : grade(main.hookTakeBps, T.hookTake);
    if (take) {
      findings.push({
        id: "HG-D1", severity: take, title: `Hook took ${(main.hookTakeBps / 100).toFixed(2)}% of the swap`,
        evidence: { hookTakeBps: main.hookTakeBps, paid: main.paid.toString(), poolIn: main.clIn.toString(), poolOut: main.clOut.toString(), received: main.received.toString(), hookPoolManagerCalls: main.hookPmCalls },
      });
    }
    if (main.lpFeePips != null) {
      const feeBps = main.lpFeePips / 100;
      const g = grade(feeBps, T.fee);
      if (g) findings.push({ id: "HG-D2", severity: g, title: `LP fee charged on this swap: ${feeBps / 100}%`, evidence: { lpFeePips: main.lpFeePips, poolKeyFee: key.fee } });
    }
    if (ref) {
      refDevBps = ref.out > main.received ? bps(ref.out - main.received, ref.out) : 0;
      const g = grade(refDevBps, T.refDev);
      if (g) findings.push({ id: "HG-D3", severity: g, title: `Output ${(refDevBps / 100).toFixed(2)}% below a hookless pool for the same pair`, evidence: { received: main.received.toString(), referenceOut: ref.out.toString(), referenceFee: ref.fee, referenceSource: ref.source } });
    }
    if (main.foreignSwaps.length) {
      const crit = refDevBps != null && refDevBps >= T.refDev.med;
      findings.push({
        id: "HG-D5", severity: crit ? "CRITICAL" : "HIGH", title: `${main.foreignSwaps.length} other swap(s) ran on this pool inside your transaction`,
        evidence: { swaps: main.foreignSwaps.map((s) => ({ sender: s.sender, amount0: s.amount0.toString(), amount1: s.amount1.toString() })) },
      });
    }
    if (main.externalCalls.length) {
      findings.push({ id: "HG-D6", severity: "HIGH", title: "Hook calls unknown contracts during the swap", evidence: { calls: main.externalCalls } });
    }
    if (main.gasUsed > T.gasHigh) findings.push({ id: "HG-D9", severity: "MED", title: "Swap uses unusually much gas", evidence: { gasUsed: main.gasUsed.toString() } });

    if (sell && !sell.ok) {
      findings.push({ id: "HG-D4", severity: "CRITICAL", title: "Cannot sell the bought token back from a fresh address", evidence: { reason: sell.reason } });
    } else if (sell?.ok && sell.lossBps != null) {
      const feeBps = (main.lpFeePips ?? 3000) / 100;
      const limit = 2 * feeBps + 300;
      if (sell.lossBps > limit) {
        findings.push({ id: "HG-D4", severity: "HIGH", title: `Round trip loses ${(sell.lossBps / 100).toFixed(2)}%`, evidence: { roundTripLossBps: sell.lossBps, expectedMaxBps: limit } });
      }
    }

    if (big) {
      const ev: Record<string, unknown> = { sizeMultiplier: Number(T.sizeMultiplier), base: runSummary(main), larger: runSummary(big) };
      if (!big.ok) {
        findings.push({ id: "HG-D8", severity: "HIGH", title: `Swap reverts at ${T.sizeMultiplier}x size`, evidence: ev });
      } else {
        const feeA = (main.lpFeePips ?? 0) / 100;
        const feeB = (big.lpFeePips ?? 0) / 100;
        const diverges = Math.abs(feeB - feeA) > T.divergenceBps ||
        (!hookHandled && Math.abs(big.hookTakeBps - main.hookTakeBps) > T.divergenceBps);
        if (diverges) {
          const crit = feeB >= T.fee.critical || big.hookTakeBps >= T.hookTake.critical;
          findings.push({
            id: "HG-D8", severity: crit ? "CRITICAL" : "HIGH",
            title: `Hook treats larger trades differently: fee ${feeA / 100}% -> ${feeB / 100}%, take ${main.hookTakeBps / 100}% -> ${big.hookTakeBps / 100}%`,
            evidence: ev,
          });
        }
      }
    }
  }

  if (skipped.length) {
    findings.push({ id: "HG-T0", severity: "MED", title: `Time budget exceeded, skipped: ${skipped.join(", ")}`, evidence: { budgetMs: BUDGET_MS, elapsedMs: Date.now() - t0 } });
  }

  const { verdict, score: sc } = score(findings);
  const worst = findings.filter((f) => f.severity !== "INFO").sort((a, b) => rank(b.severity) - rank(a.severity))[0];
  const minAmountOut = main.ok && verdict === "ALLOW" ? (main.received * 995n) / 1000n : null;
  return {
    verdict,
    score: sc,
    confidence: ref ? "high" : "medium",
    summary: worst ? worst.title : "No harmful hook behavior found in the tested scenarios.",
    findings,
    sim: {
      chainId: req.chainId,
      block: Number(block),
      poolId: id,
      poolKey: key,
      zeroForOne: req.zeroForOne,
      amountIn: amountIn.toString(),
      hookData: req.hookData ?? "0x",
      swapper: swapper ?? null,
      received: main.received.toString(),
      referenceOut: ref?.out.toString() ?? null,
      referenceSource: ref?.source ?? null,
      refDeviationBps: refDevBps,
      lpFeeBps: main.lpFeePips == null ? null : main.lpFeePips / 100,
      hookTakeBps: main.hookTakeBps,
      sellBack: sell ? { ok: sell.ok, reason: sell.reason, received: sell.received?.toString(), roundTripLossBps: sell.lossBps } : null,
      gasUsed: main.gasUsed.toString(),
      minAmountOut: minAmountOut?.toString() ?? null,
      hook: { address: key.hooks, ...st.info },
      elapsedMs: Date.now() - t0,
    },
    disclaimer: DISCLAIMER,
  };
}

const rank = (s: string) => ({ CRITICAL: 3, HIGH: 2, MED: 1, INFO: 0 })[s] ?? 0;
export type CheckResult = Awaited<ReturnType<typeof checkOn>>;
