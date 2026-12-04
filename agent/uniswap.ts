import type { Address, Hex } from "viem";
import type { PoolKey } from "../engine/types.js";

const API = "https://trade-api.gateway.uniswap.org/v1";

export type Hop = { poolKey: PoolKey; zeroForOne: boolean; amountIn: string; amountOut: string; poolId: string };

export async function quote(p: { chainId: number; tokenIn: Address; tokenOut: Address; amount: string; swapper: Address }) {
  const res = await fetch(`${API}/quote`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.UNISWAP_API_KEY!,
      "x-agent-info": "hookguard-demo-agent/0.1",
    },
    body: JSON.stringify({
      type: "EXACT_INPUT", amount: p.amount, tokenInChainId: p.chainId, tokenOutChainId: p.chainId,
      tokenIn: p.tokenIn, tokenOut: p.tokenOut, swapper: p.swapper, protocols: ["V4"],
      hooksOptions: "V4_HOOKS_INCLUSIVE",
    }),
  });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`uniswap quote ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body as {
    quote: { route: any[][]; output: { amount: string; minimumAmount: string }; routeString: string; quoteId: string };
    swapTransaction?: { to: Address; data: Hex; value: string; chainId: number; gasLimit?: string };
  };
}

// v4 hops in the quote carry the full pool key, so every hook on the route can be checked
export function v4Hops(route: any[][]): Hop[] {
  const hops: Hop[] = [];
  for (const path of route) {
    for (const h of path) {
      if (h.type !== "v4-pool") continue;
      const a = h.tokenIn.address.toLowerCase();
      const b = h.tokenOut.address.toLowerCase();
      const [c0, c1] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
      hops.push({
        poolKey: { currency0: c0, currency1: c1, fee: Number(h.fee), tickSpacing: Number(h.tickSpacing), hooks: h.hooks },
        zeroForOne: a === c0,
        amountIn: h.amountIn ?? h.amount,
        amountOut: h.amountOut,
        poolId: h.address,
      });
    }
  }
  return hops;
}
