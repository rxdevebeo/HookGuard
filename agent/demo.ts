import "dotenv/config";
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, parseAbi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { AccountId, Client, PrivateKey } from "@hiero-ledger/sdk";
import { HederaAgentAPI } from "@hashgraph/hedera-agent-kit";
import { hookGuardPlugin } from "../agentkit/plugin.js";
import { quote, v4Hops } from "./uniswap.js";
import type { PoolKey } from "../engine/types.js";

// demo trading agent: asks Hook Guard before every swap and only executes on ALLOW
const CHAIN_ID = 11155111;
const rpc = `https://eth-sepolia.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY}`;
const pk = process.env.HOOKGUARD_BURNER_PRIVATE_KEY!;
const account = privateKeyToAccount((pk.startsWith("0x") ? pk : `0x${pk}`) as Hex);
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) });
const wallet = createWalletClient({ chain: sepolia, transport: http(rpc), account });
const execute = !process.argv.includes("--dry-run");

const say = (m: string) => console.log(`[agent] ${m}`);

const hClient = Client.forTestnet().setMaxAttempts(30).setOperator(
  AccountId.fromString(process.env.HEDERA_AGENT_ACCOUNT_ID!),
  PrivateKey.fromStringECDSA(process.env.HEDERA_AGENT_PRIVATE_KEY!.replace(/^0x/, "")),
);
const plugin = hookGuardPlugin({
  payerAccountId: process.env.HEDERA_AGENT_ACCOUNT_ID!,
  payerPrivateKey: process.env.HEDERA_AGENT_PRIVATE_KEY!,
  payerKeyType: process.env.HEDERA_AGENT_KEY_TYPE,
});
const ctx = { accountId: process.env.HEDERA_AGENT_ACCOUNT_ID };
const kit = new HederaAgentAPI(hClient, ctx as any, plugin.tools(ctx as any));

async function tool(method: string, args: unknown) {
  const out = await kit.run(method, args);
  const parsed = typeof out === "string" ? JSON.parse(out) : out;
  return parsed as { raw: any; humanMessage: string };
}

async function guard(poolKey: PoolKey, zeroForOne: boolean, amountIn: string) {
  say(`asking Hook Guard about pool hooks=${poolKey.hooks} fee=${poolKey.fee} amountIn=${amountIn}`);
  const r = await tool("hookguard_check_swap", { chainId: CHAIN_ID, poolKey, zeroForOne, amountIn, agentAddress: account.address });
  say(r.humanMessage);
  for (const f of r.raw.findings ?? []) if (f.severity !== "INFO") say(`  ${f.id} ${f.severity}: ${f.title}`);
  if (r.raw.payment?.transaction) say(`  payment: https://hashscan.io/testnet/transaction/${r.raw.payment.transaction}`);
  if (r.raw.hcs?.sequence) say(`  verdict log: HCS ${r.raw.hcs.topicId} #${r.raw.hcs.sequence}`);
  return r.raw;
}

async function fixtureRun(name: string) {
  const d = JSON.parse(readFileSync("contracts/deployments/11155111.json", "utf8"));
  const [hooks, fee, tickSpacing] = String(d[name]).split(",");
  const poolKey: PoolKey = { currency0: d.currency0, currency1: d.currency1, fee: Number(fee), tickSpacing: Number(tickSpacing), hooks: hooks as Address };
  const zeroForOne = d.currency0.toLowerCase() === d.HGA.toLowerCase();
  const amountIn = process.env.AMOUNT ?? "1000000000000000000";
  say(`goal: buy HGB with ${Number(amountIn) / 1e18} HGA in pool ${name}`);
  const v = await guard(poolKey, zeroForOne, amountIn);
  if (v.verdict !== "ALLOW") return say(`verdict ${v.verdict}: not swapping. No funds at risk.`);
  if (!execute) return say("dry run: would swap now");
  const erc20 = parseAbi(["function approve(address,uint256) returns (bool)"]);
  const routerAbi = parseAbi(["function swapExactIn((address,address,uint24,int24,address),bool,uint256,uint256,bytes,address) payable returns (uint256,uint256)"]);
  let h = await wallet.writeContract({ address: d.HGA, abi: erc20, functionName: "approve", args: [d.router, BigInt(amountIn)] });
  await pub.waitForTransactionReceipt({ hash: h });
  const minOut = BigInt(v.sim.minAmountOut);
  h = await wallet.writeContract({
    address: d.router, abi: routerAbi, functionName: "swapExactIn",
    args: [[poolKey.currency0, poolKey.currency1, poolKey.fee, poolKey.tickSpacing, poolKey.hooks], zeroForOne, BigInt(amountIn), minOut, "0x", account.address],
  });
  const r = await pub.waitForTransactionReceipt({ hash: h });
  say(`swapped with minOut=${minOut} (from simulation): ${r.status} https://sepolia.etherscan.io/tx/${h}`);
}

async function uniswapRun() {
  const tokenIn = (process.env.TOKEN_IN ?? "0x0000000000000000000000000000000000000000") as Address;
  const tokenOut = (process.env.TOKEN_OUT ?? "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238") as Address; // Sepolia USDC
  const amount = process.env.AMOUNT ?? "10000000000000000";
  say(`goal: swap ${amount} of ${tokenIn} for ${tokenOut} on Sepolia via the Uniswap API`);
  const q = await quote({ chainId: CHAIN_ID, tokenIn, tokenOut, amount, swapper: account.address });
  say(`Uniswap quote ${q.quote.quoteId}: out=${q.quote.output.amount} min=${q.quote.output.minimumAmount}`);
  say(`route: ${q.quote.routeString}`);
  const hops = v4Hops(q.quote.route);
  for (const hop of hops) {
    const v = await guard(hop.poolKey, hop.zeroForOne, hop.amountIn);
    if (v.verdict === "BLOCK") return say("a pool on the route is BLOCKed: aborting the whole swap.");
    if (v.verdict === "WARN") return say("a pool on the route needs review (WARN): not swapping automatically.");
  }
  if (!execute) return say("dry run: would send the Uniswap swap now");
  const tx = q.swapTransaction!;
  if (tx.chainId !== CHAIN_ID) throw new Error("refusing to send a transaction outside Sepolia");
  const h = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value ?? 0), gas: tx.gasLimit ? BigInt(tx.gasLimit) : undefined });
  const r = await pub.waitForTransactionReceipt({ hash: h });
  say(`executed Uniswap API swap: ${r.status} https://sepolia.etherscan.io/tx/${h}`);
}

const mode = process.argv[2] ?? "uniswap";
await (mode === "uniswap" ? uniswapRun() : fixtureRun(mode));
hClient.close();
process.exit(0);
