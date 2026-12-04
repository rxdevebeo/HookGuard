import "dotenv/config";
import { check } from "../engine/check.js";
import { stopAll } from "../engine/anvil.js";
import { quote, v4Hops } from "../agent/uniswap.js";

// pull hooked v4 pools from Uniswap API mainnet routes and run them through the engine on a mainnet fork (read-only)
const ETH = "0x0000000000000000000000000000000000000000";
const pairs: [string, string, string][] = [
  [ETH, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "100000000000000000"],
  ["0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "0xdAC17F958D2ee523a2206206994597C13D831ec7", "100000000"],
  [ETH, "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", "100000000000000000"],
];
for (const [tokenIn, tokenOut, amount] of pairs) {
  const q: any = await fetch("https://trade-api.gateway.uniswap.org/v1/quote", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": process.env.UNISWAP_API_KEY! },
    body: JSON.stringify({ type: "EXACT_INPUT", amount, tokenInChainId: 1, tokenOutChainId: 1, tokenIn, tokenOut,
      swapper: "0x9738E56b6df86e9156191bC5F6d400B7Ee8317e2", protocols: ["V4"], hooksOptions: "V4_HOOKS_ONLY" }),
  }).then((r) => r.json());
  for (const hop of v4Hops(q.quote?.route ?? [])) {
    if (BigInt(hop.poolKey.hooks) === 0n) continue;
    try {
      const r = await check({ chainId: 1, poolKey: hop.poolKey, zeroForOne: hop.zeroForOne, amountIn: hop.amountIn ?? amount });
      console.log(`${hop.poolKey.hooks} fee=${hop.poolKey.fee} ${r.verdict} score=${r.score} ${r.sim.elapsedMs}ms ref=${r.sim.referenceOut ?? "-"} recv=${r.sim.received} take=${r.sim.hookTakeBps}bps lp=${r.sim.lpFeeBps} | ${r.findings.map((f) => `${f.id}:${f.severity}`).join(" ")}`);
      if (process.env.VERBOSE) console.log(JSON.stringify(r.findings, null, 1));
    } catch (e: any) {
      console.log(`${hop.poolKey.hooks} ERR ${String(e.message).slice(0, 200)}`);
    }
  }
}
stopAll();
