import type { Address, Hex, PublicClient } from "viem";
import type { Finding, PoolKey } from "./types.js";

export const FLAGS: [number, string][] = [
  [0x2000, "beforeInitialize"],
  [0x1000, "afterInitialize"],
  [0x0800, "beforeAddLiquidity"],
  [0x0400, "afterAddLiquidity"],
  [0x0200, "beforeRemoveLiquidity"],
  [0x0100, "afterRemoveLiquidity"],
  [0x0080, "beforeSwap"],
  [0x0040, "afterSwap"],
  [0x0020, "beforeDonate"],
  [0x0010, "afterDonate"],
  [0x0008, "beforeSwapReturnsDelta"],
  [0x0004, "afterSwapReturnsDelta"],
  [0x0002, "afterAddLiquidityReturnsDelta"],
  [0x0001, "afterRemoveLiquidityReturnsDelta"],
];

export const DYNAMIC_FEE_FLAG = 0x800000;
const EIP1967_IMPL = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const EIP1967_ADMIN = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";
const EIP1967_BEACON = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";
// keccak256("org.zeppelinos.proxy.implementation"), used by old OpenZeppelin proxies
const OZ_LEGACY_IMPL = "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3";

export function decodeFlags(hook: Address): string[] {
  const bits = Number(BigInt(hook) & 0x3fffn);
  return FLAGS.filter(([b]) => bits & b).map(([, n]) => n);
}

const ENV_OPS: Record<number, string> = {
  0x32: "ORIGIN",
  0x33: "CALLER",
  0x41: "COINBASE",
  0x3a: "GASPRICE",
  0x40: "BLOCKHASH",
  0x42: "TIMESTAMP",
  0x43: "NUMBER",
  0x44: "PREVRANDAO",
  0x45: "GASLIMIT",
  0x46: "CHAINID",
  0x48: "BASEFEE",
  0x3b: "EXTCODESIZE",
  0x3f: "EXTCODEHASH",
  0x47: "SELFBALANCE",
  0x31: "BALANCE",
  0x5a: "GAS",
};

export function scanOpcodes(code: Hex) {
  const b = Buffer.from(code.slice(2), "hex");
  const env = new Set<string>();
  let delegatecall = false;
  let selfdestruct = false;
  for (let i = 0; i < b.length; i++) {
    const op = b[i];
    if (op >= 0x60 && op <= 0x7f) {
      i += op - 0x5f;
      continue;
    }
    if (op === 0xfe) break; // metadata / data section after INVALID marker is not code we care about
    if (ENV_OPS[op]) env.add(ENV_OPS[op]);
    if (op === 0xf4) delegatecall = true;
    if (op === 0xff) selfdestruct = true;
  }
  return { env: [...env], delegatecall, selfdestruct };
}

export async function staticChecks(client: PublicClient, key: PoolKey) {
  const findings: Finding[] = [];
  const hook = key.hooks;
  const flags = decodeFlags(hook);
  const info: Record<string, unknown> = { flags, dynamicFee: key.fee === DYNAMIC_FEE_FLAG };

  if (BigInt(hook) === 0n) return { findings, info: { ...info, hookless: true } };

  const code = (await client.getCode({ address: hook })) ?? "0x";
  info.codeSize = (code.length - 2) / 2;
  if (code === "0x") {
    findings.push({ id: "HG-S0", severity: "HIGH", title: "Hook address has no code" });
    return { findings, info };
  }

  const deltaFlags = flags.filter((f) => f.endsWith("ReturnsDelta"));
  if (flags.includes("beforeSwapReturnsDelta")) {
    findings.push({
      id: "HG-S1",
      severity: "MED",
      title: "Hook can replace the swap (beforeSwapReturnsDelta)",
      evidence: { flags },
    });
  } else if (deltaFlags.length) {
    findings.push({ id: "HG-S1", severity: "INFO", title: "Hook can move value via return deltas", evidence: { flags } });
  }

  const [impl, admin, beacon, legacy] = await Promise.all([
    client.getStorageAt({ address: hook, slot: EIP1967_IMPL }),
    client.getStorageAt({ address: hook, slot: EIP1967_ADMIN }),
    client.getStorageAt({ address: hook, slot: EIP1967_BEACON }),
    client.getStorageAt({ address: hook, slot: OZ_LEGACY_IMPL }),
  ]);
  const ops = scanOpcodes(code);
  const set = (v?: string) => !!v && BigInt(v) !== 0n;
  const isProxy = set(impl) || set(beacon) || set(legacy);
  if (isProxy || ops.delegatecall || ops.selfdestruct) {
    findings.push({
      id: "HG-S3",
      severity: "HIGH",
      title: "Hook code can change after this check",
      evidence: {
        eip1967Implementation: set(impl) ? "0x" + impl!.slice(26) : null,
        eip1967Beacon: set(beacon) ? "0x" + beacon!.slice(26) : null,
        legacyProxyImplementation: set(legacy) ? "0x" + legacy!.slice(26) : null,
        eip1967Admin: set(admin) ? "0x" + admin!.slice(26) : null,
        delegatecall: ops.delegatecall,
        selfdestruct: ops.selfdestruct,
      },
    });
  }
  if (ops.env.length) {
    findings.push({
      id: "HG-S4",
      severity: "INFO",
      title: "Hook reads environment (behavior may depend on caller, time or block)",
      evidence: { opcodes: ops.env },
    });
  }
  if (key.fee === DYNAMIC_FEE_FLAG) {
    findings.push({ id: "HG-S6", severity: "INFO", title: "Dynamic-fee pool: the hook sets the LP fee per swap" });
  }
  return { findings, info };
}
