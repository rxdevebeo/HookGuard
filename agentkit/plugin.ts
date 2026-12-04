import { z } from "zod";
import type { Plugin, Tool } from "@hashgraph/hedera-agent-kit";
import { checkSwap, payingFetch, resolveService, type ServiceInfo } from "../client/hookguard.js";

const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

const checkParams = z.object({
  chainId: z.number().int().default(11155111).describe("EVM chain id of the Uniswap v4 pool"),
  poolKey: z.object({
    currency0: addr, currency1: addr, fee: z.number().int(), tickSpacing: z.number().int(), hooks: addr,
  }).describe("Uniswap v4 PoolKey of the pool the agent wants to swap in"),
  zeroForOne: z.boolean().describe("true to sell currency0 for currency1"),
  amountIn: z.string().regex(/^\d+$/).describe("exact input amount in raw token units"),
  agentAddress: addr.optional().describe("the EVM address that will send the swap, to replay it as that sender"),
});

export type HookGuardPluginConfig = {
  payerAccountId: string;
  payerPrivateKey: string;
  payerKeyType?: string;
  ensName?: string;
};

export function hookGuardPlugin(cfg: HookGuardPluginConfig): Plugin {
  let svc: ServiceInfo | null = null;
  const pay = payingFetch(cfg.payerAccountId, cfg.payerPrivateKey, cfg.payerKeyType);
  const service = async () => (svc ??= await resolveService(cfg.ensName));

  const check: Tool = {
    method: "hookguard_check_swap",
    name: "Hook Guard: check a Uniswap v4 swap",
    description:
      "Before swapping on a Uniswap v4 pool, simulate the exact swap on a fork and get a signed ALLOW/WARN/BLOCK verdict. " +
      "Pays a small x402 fee in testnet USDC on Hedera. Never swap when the verdict is BLOCK, when it is WARN without review, " +
      "or when the verdict signature is not verified.",
    parameters: checkParams,
    execute: async (_client, _context, params) => {
      const p = checkParams.parse(params);
      const r = await checkSwap(await service(), pay, p as any);
      const v = r.verdict;
      return {
        raw: { status: "SUCCESS", verdict: v.verdict, score: v.score, findings: v.findings, sim: v.sim, payment: r.payment, hcs: v.hcs, signatureOk: r.signatureOk },
        humanMessage: `Hook Guard verdict ${v.verdict} (score ${v.score}): ${v.summary}` +
          (r.payment?.transaction ? ` | paid ${r.payment.transaction}` : "") +
          (r.signatureOk ? " | signature verified" : " | SIGNATURE NOT VERIFIED"),
      };
    },
  };

  const info: Tool = {
    method: "hookguard_service_info",
    name: "Hook Guard: service info",
    description: "Resolve the Hook Guard service from its ENS name and return its endpoint, price and signing key.",
    parameters: z.object({}),
    execute: async () => {
      const s = await service();
      const wk = await (await fetch(`${s.endpoint}/.well-known/hookguard.json`)).json();
      return { raw: { status: "SUCCESS", service: s, wellKnown: wk }, humanMessage: `Hook Guard at ${s.endpoint} (via ${s.source})` };
    },
  };

  return { name: "hookguard", version: "0.1.0", description: "Pre-swap safety checks for Uniswap v4 hooks", tools: () => [check, info] };
}
