import "dotenv/config";
import { createPublicClient, encodeFunctionData, http, namehash, parseAbi, type Address, type Hex } from "viem";
import { mainnet } from "viem/chains";
import { normalize } from "viem/ens";
import { privateKeyToAccount } from "viem/accounts";

function dnsEncode(name: string): Hex {
  const out: number[] = [];
  for (const label of name.split(".")) {
    out.push(label.length, ...new TextEncoder().encode(label));
  }
  out.push(0);
  return ("0x" + Buffer.from(out).toString("hex")) as Hex;
}

import { ENS_KEYS } from "../client/hookguard.js";

// Prints the resolver calldata that sets Hook Guard's ENS text records.
// It does not send anything: the name owner signs this transaction from their own wallet.
const name = normalize(process.env.HOOKGUARD_ENS_NAME ?? "hookguard.eth");
const endpoint = process.argv[2];
if (!endpoint) throw new Error("usage: tsx scripts/ens-records.ts https://your-public-url");
const signer = privateKeyToAccount(process.env.HOOKGUARD_ATTEST_PRIVATE_KEY as `0x${string}`).address;

const pc = createPublicClient({ chain: mainnet, transport: http(`https://eth-mainnet.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY}`) });
const resolver = await pc.getEnsResolver({ name });
const registry = "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e" as const;
const registryAbi = parseAbi(["function owner(bytes32) view returns (address)"]);
const v1Owner = await pc.readContract({ address: registry, abi: registryAbi, functionName: "owner", args: [namehash(name)] });
const owner = v1Owner !== "0x0000000000000000000000000000000000000000"
  ? v1Owner
  : ((await pc.getEnsAddress({ name })) ?? "0x0000000000000000000000000000000000000000");

const records: Record<string, string> = {
  [ENS_KEYS.endpoint]: endpoint,
  [ENS_KEYS.signer]: signer,
  [ENS_KEYS.context]: `Hook Guard: pre-swap safety checks for Uniswap v4 hooks. POST ${endpoint}/v1/check/swap, x402 exact on hedera:testnet, 0.01 USDC. Verdicts are signed by ${signer}. Manifest: ${endpoint}/.well-known/hookguard.json`,
  url: endpoint,
  description: "Pre-swap safety check for trading agents on Uniswap v4",
};

const v2 = parseAbi(["function setText(bytes name, string key, string value)"]);
const abi = parseAbi(["function setText(bytes32 node, string key, string value)", "function multicall(bytes[] data) returns (bytes[])"]);
const dnsName = dnsEncode(name);
const txs: { key: string; to: Address; data: Hex; gas: string | null }[] = [];
let style: "v1" | "v2" = "v1";
for (const [k, v] of Object.entries(records)) {
  let data = encodeFunctionData({ abi: v2, functionName: "setText", args: [dnsName, k, v] });
  try {
    await pc.call({ account: owner, to: resolver, data });
    style = "v2";
  } catch {
    style = "v1";
    data = encodeFunctionData({ abi, functionName: "setText", args: [namehash(name), k, v] });
    await pc.call({ account: owner, to: resolver, data });
  }
  const gas = await pc.estimateGas({ account: owner, to: resolver, data }).catch(() => null);
  txs.push({ key: k, to: resolver, data, gas: gas?.toString() ?? null });
}

let batched: Hex | null = null;
if (style === "v1") {
  batched = encodeFunctionData({ abi, functionName: "multicall", args: [txs.map((t) => t.data)] });
}

console.log(JSON.stringify({
  name, owner, resolver, resolverStyle: style, records,
  note: batched
    ? "one transaction: `batched` (resolver multicall)"
    : "one transaction per record, send each `transactions[i].data` from the owner wallet; nothing is sent by this script",
  batched,
  transactions: txs,
}, null, 2));
