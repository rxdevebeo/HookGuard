import "dotenv/config";
import { readFileSync } from "node:fs";
import {
  encodeDeployData, encodeFunctionData, keccak256, parseAbi, concat, type Address, type Hex,
} from "viem";
import { check } from "../engine/check.js";
import { getFork, stopAll } from "../engine/anvil.js";
import { ensureRouter, freshAccount, receipt } from "../engine/sim.js";

// deploys the router-aware rug on a local Sepolia fork (nothing is sent to the real chain) and runs the engine on it
const d = JSON.parse(readFileSync("contracts/deployments/11155111.json", "utf8"));
const art = (n: string) => {
  const j = JSON.parse(readFileSync(`contracts/out/${n}.sol/${n}.json`, "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object as Hex };
};
const CREATE2 = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const pm: Address = d.poolManager;

const fork = await getFork(11155111);
const c = fork.client;
const deployer = await freshAccount(c);

async function deployCreate2(initCode: Hex, flags: number) {
  const initHash = keccak256(initCode);
  for (let i = 0n; i < 2_000_000n; i++) {
    const salt = ("0x" + i.toString(16).padStart(64, "0")) as Hex;
    const a = ("0x" + keccak256(concat(["0xff", CREATE2, salt, initHash])).slice(26)) as Address;
    if ((BigInt(a) & 0x3fffn) === BigInt(flags) && ((await c.getCode({ address: a })) ?? "0x") === "0x") {
      const h = await c.sendTransaction({ account: deployer, chain: null, to: CREATE2, data: concat([salt, initCode]) });
      await receipt(c, h);
      return a;
    }
  }
  throw new Error("no salt");
}

async function send(from: Address, to: Address, data: Hex) {
  const h = await c.sendTransaction({ account: from, chain: null, to, data });
  const r = await receipt(c, h);
  if (r.status !== "success") throw new Error(`tx to ${to} failed`);
}

const prober = await ensureRouter(fork);
const proberHash = await c.getCode({ address: prober }).then((code) => keccak256(code!));

const erc20 = parseAbi(["function mint(address,uint256)", "function approve(address,uint256) returns (bool)", "function owner() view returns (address)"]);
const tokenOwner = await c.readContract({ address: d.HGA, abi: erc20, functionName: "owner" }) as Address;
await c.impersonateAccount({ address: tokenOwner });
await c.setBalance({ address: tokenOwner, value: 10n ** 18n });

const pmAbi = parseAbi(["function initialize((address,address,uint24,int24,address),uint160) returns (int24)"]);
const routerAbi = parseAbi([
  "function modifyLiquidity((address,address,uint24,int24,address),(int24,int24,int256,bytes32),bytes) payable",
]);

const rug = art("RouterAwareRug");
async function setup(trusted: Hex, label: string) {
  const init = encodeDeployData({ abi: rug.abi, bytecode: rug.bytecode, args: [pm, tokenOwner, trusted] });
  const hook = await deployCreate2(init, 0x0088);
  const key = { currency0: d.currency0, currency1: d.currency1, fee: 3000, tickSpacing: 60, hooks: hook };
  await send(deployer, pm, encodeFunctionData({ abi: pmAbi, functionName: "initialize", args: [[key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks], 79228162514264337593543950336n] }));
  for (const t of [d.currency0, d.currency1]) {
    await send(tokenOwner, t, encodeFunctionData({ abi: erc20, functionName: "mint", args: [tokenOwner, 10n ** 24n] }));
    await send(tokenOwner, t, encodeFunctionData({ abi: erc20, functionName: "approve", args: [prober, 10n ** 24n] }));
  }
  await send(tokenOwner, prober, encodeFunctionData({
    abi: routerAbi, functionName: "modifyLiquidity",
    args: [[key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks], [-887220, 887220, 100_000n * 10n ** 18n, ("0x" + "0".repeat(64)) as Hex], "0x"],
  }));
  const zeroForOne = d.currency0.toLowerCase() === d.HGA.toLowerCase();
  const r = await check({ chainId: 11155111, poolKey: key as any, zeroForOne, amountIn: "1000000000000000000" });
  console.log(`${label.padEnd(34)} hook=${hook} verdict=${r.verdict} score=${r.score} recv=${r.sim.received} | ${r.findings.map((f) => `${f.id}:${f.severity}`).join(" ")}`);
}

await setup(proberHash, "trusted = prober codehash");
await setup(("0x" + "11".repeat(32)) as Hex, "trusted = some other router");
stopAll();
