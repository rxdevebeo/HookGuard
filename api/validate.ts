import type { CheckRequest } from "../engine/types.js";
import { CHAINS } from "../engine/anvil.js";

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const HEX = /^0x([0-9a-fA-F]{2})*$/;
const UINT = /^\d{1,78}$/;
// exactInput swaps are capped by v4 at int128
const MAX_AMOUNT = (1n << 127n) - 1n;

export class BadRequest extends Error {}

export function validate(b: any): CheckRequest {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw new BadRequest("json body required");
  const k = b.poolKey;
  if (!k || typeof k !== "object" || ![k.currency0, k.currency1, k.hooks].every((a) => typeof a === "string" && ADDR.test(a))) {
    throw new BadRequest("poolKey with currency0, currency1, hooks required");
  }
  if (BigInt(k.currency0) >= BigInt(k.currency1)) throw new BadRequest("poolKey.currency0 must be less than currency1");
  if (!Number.isInteger(k.fee) || k.fee < 0 || k.fee > 0xffffff) throw new BadRequest("poolKey.fee must be a uint24");
  if (!Number.isInteger(k.tickSpacing) || k.tickSpacing < 1 || k.tickSpacing > 32767) throw new BadRequest("poolKey.tickSpacing must be 1..32767");
  if (typeof b.zeroForOne !== "boolean") throw new BadRequest("zeroForOne must be boolean");
  if (typeof b.amountIn !== "string" || !UINT.test(b.amountIn)) throw new BadRequest("amountIn must be a positive integer string (raw units)");
  const amount = BigInt(b.amountIn);
  if (amount === 0n || amount > MAX_AMOUNT) throw new BadRequest("amountIn out of range");
  const chainId = b.chainId ?? 11155111;
  if (!Number.isInteger(chainId) || !CHAINS[chainId]) throw new BadRequest(`chainId must be one of ${Object.keys(CHAINS).join(", ")}`);
  if (b.hookData !== undefined && (typeof b.hookData !== "string" || !HEX.test(b.hookData) || b.hookData.length > 2 + 2 * 4096)) {
    throw new BadRequest("hookData must be 0x-prefixed hex, at most 4096 bytes");
  }
  if (b.agentAddress !== undefined && (typeof b.agentAddress !== "string" || !ADDR.test(b.agentAddress))) {
    throw new BadRequest("agentAddress must be an address");
  }
  return {
    chainId, poolKey: { currency0: k.currency0, currency1: k.currency1, fee: k.fee, tickSpacing: k.tickSpacing, hooks: k.hooks },
    zeroForOne: b.zeroForOne, amountIn: amount.toString(), hookData: b.hookData, agentAddress: b.agentAddress,
  };
}

const SECRET_URL = /https?:\/\/[^\s"']+/g;

// error text can carry the RPC url with the API key in it
export function safeError(e: unknown): string {
  let m = String((e as any)?.message ?? e);
  m = m.replace(SECRET_URL, "<url>");
  for (const name of ["ALCHEMY_API_KEY", "HEDERA_SERVICE_PRIVATE_KEY", "HOOKGUARD_ATTEST_PRIVATE_KEY", "UNISWAP_API_KEY"]) {
    const v = process.env[name];
    if (v && v.length > 6) m = m.split(v).join("<redacted>");
  }
  return m.slice(0, 300);
}
