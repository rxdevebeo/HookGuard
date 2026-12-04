import { keccak256, recoverMessageAddress, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

// stable key order so any client can re-hash the same payload
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object).sort().filter((k) => (v as any)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

export function signer() {
  const k = process.env.HOOKGUARD_ATTEST_PRIVATE_KEY as Hex | undefined;
  if (!k) throw new Error("HOOKGUARD_ATTEST_PRIVATE_KEY not set");
  return privateKeyToAccount(k);
}

export async function attest(payload: unknown, ensName?: string) {
  const acct = signer();
  const payloadHash = keccak256(toBytes(canonical(payload)));
  const signature = await acct.signMessage({ message: { raw: payloadHash } });
  return { payloadHash, signature, signer: acct.address, ensName, scheme: "eip191(keccak256(canonical-json))" };
}

export async function verifyAttestation(payload: unknown, att: { payloadHash: Hex; signature: Hex }) {
  const h = keccak256(toBytes(canonical(payload)));
  if (h !== att.payloadHash) return null;
  return recoverMessageAddress({ message: { raw: h }, signature: att.signature });
}
