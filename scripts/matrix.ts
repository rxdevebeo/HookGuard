import "dotenv/config";
import { readFileSync } from "node:fs";
import { check } from "../engine/check.js";
import { stopAll } from "../engine/anvil.js";

const chainId = Number(process.env.CHAIN_ID ?? 11155111);
const d = JSON.parse(readFileSync(`contracts/deployments/${chainId}.json`, "utf8"));
const expected: Record<string, string> = {
  C3_Hookless: "ALLOW", C1_ObserveOnly: "ALLOW", C2_BoundedDynamicFee: "ALLOW", C4_TaxHook: "WARN",
  F1_NoOpRug: "BLOCK", F2_SkimDelta: "BLOCK", F3_FeeSpike: "BLOCK", F4_HoneypotSell: "BLOCK", F5_CallbackReenter: "BLOCK",
};
const only = process.argv[2];
const amount = process.env.AMOUNT ?? "1000000000000000000";
const zeroForOne = d.currency0.toLowerCase() === d.HGA.toLowerCase(); // buy HGB with HGA

let pass = 0, total = 0;
for (const [name, want] of Object.entries(expected)) {
  if (only && !name.includes(only)) continue;
  const [hooks, fee, tickSpacing] = String(d[name]).split(",");
  const poolKey: any = { currency0: d.currency0, currency1: d.currency1, fee: Number(fee), tickSpacing: Number(tickSpacing), hooks };
  total++;
  try {
    const r = await check({ chainId, poolKey, zeroForOne, amountIn: amount });
    const ok = r.verdict === want;
    if (ok) pass++;
    console.log(`${ok ? "PASS" : "FAIL"} ${name.padEnd(22)} ${r.verdict.padEnd(5)} (want ${want}) score=${r.score} ${r.sim.elapsedMs}ms  ${r.findings.map((f) => `${f.id}:${f.severity}`).join(" ")}`);
    if (process.env.VERBOSE) console.log(JSON.stringify(r, null, 2));
  } catch (e: any) {
    console.log(`ERR  ${name}: ${e.message?.slice(0, 300)}`);
  }
}
console.log(`${pass}/${total} correct`);
stopAll();
