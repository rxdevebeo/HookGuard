import "dotenv/config";
import { readFileSync } from "node:fs";
import { checkSwap, payingFetch, resolveService } from "../client/hookguard.js";

const name = process.argv[2] ?? "F4_HoneypotSell";
const d = JSON.parse(readFileSync("contracts/deployments/11155111.json", "utf8"));
const [hooks, fee, tickSpacing] = String(d[name]).split(",");
const svc = await resolveService();
console.log("service", svc);
const pay = payingFetch(process.env.HEDERA_AGENT_ACCOUNT_ID!, process.env.HEDERA_AGENT_PRIVATE_KEY!, process.env.HEDERA_AGENT_KEY_TYPE);
const r = await checkSwap(svc, pay, {
  chainId: 11155111,
  poolKey: { currency0: d.currency0, currency1: d.currency1, fee: Number(fee), tickSpacing: Number(tickSpacing), hooks: hooks as any },
  zeroForOne: d.currency0.toLowerCase() === d.HGA.toLowerCase(),
  amountIn: "1000000000000000000",
}, console.log);
console.log(JSON.stringify({ verdict: r.verdict.verdict, summary: r.verdict.summary, payment: r.payment, hcs: r.verdict.hcs, signatureOk: r.signatureOk, signer: r.recovered }, null, 2));
process.exit(0);
