import "dotenv/config";
import { createPublicClient, encodeFunctionData, http, namehash, parseAbi } from "viem";
import { mainnet } from "viem/chains";
import { normalize } from "viem/ens";
import { privateKeyToAccount } from "viem/accounts";
import { ENS_KEYS } from "../client/hookguard.js";

// Prints the resolver calldata that sets Hook Guard's ENS text records.
// It does not send anything: the name owner signs this transaction from their own wallet.
const name = normalize(process.env.HOOKGUARD_ENS_NAME ?? "hookguard.eth");
const endpoint = process.argv[2];
if (!endpoint) throw new Error("usage: tsx scripts/ens-records.ts https://your-public-url");
const signer = privateKeyToAccount(process.env.HOOKGUARD_ATTEST_PRIVATE_KEY as `0x${string}`).address;

const pc = createPublicClient({ chain: mainnet, transport: http(`https://eth-mainnet.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY}`) });
const resolver = await pc.getEnsResolver({ name });
const owner = await pc.readContract({
  address: "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e",
  abi: parseAbi(["function owner(bytes32) view returns (address)"]),
  functionName: "owner",
  args: [namehash(name)],
});

const records: Record<string, string> = {
  [ENS_KEYS.endpoint]: endpoint,
  [ENS_KEYS.signer]: signer,
  [ENS_KEYS.context]: `Hook Guard: pre-swap safety checks for Uniswap v4 hooks. POST ${endpoint}/v1/check/swap, x402 exact on hedera:testnet, 0.01 USDC. Verdicts are signed by ${signer}. Manifest: ${endpoint}/.well-known/hookguard.json`,
  url: endpoint,
  description: "Pre-swap safety check for trading agents on Uniswap v4",
};

const abi = parseAbi(["function setText(bytes32 node, string key, string value)", "function multicall(bytes[] data) returns (bytes[])"]);
const node = namehash(name);
const calls = Object.entries(records).map(([k, v]) => encodeFunctionData({ abi, functionName: "setText", args: [node, k, v] }));
const data = encodeFunctionData({ abi, functionName: "multicall", args: [calls] });
const gas = await pc.estimateGas({ account: owner, to: resolver, data }).catch(() => null);

const legacy = owner !== "0x0000000000000000000000000000000000000000";
console.log(JSON.stringify({
  name, resolver, records,
  howTo: legacy
    ? "send `transaction` from the owner wallet"
    : "name is not in the v1 registry (wildcard/v2 resolver): set the text records in the ENS app (Records > Edit) instead of raw calldata",
  transaction: legacy ? { chainId: 1, from: owner, to: resolver, value: "0", data } : null,
  estimatedGas: gas?.toString() ?? null,
}, null, 2));
