import { createPublicClient, http, type Address } from "viem";
import { mainnet } from "viem/chains";
import { normalize } from "viem/ens";
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { verifyAttestation } from "../api/attest.js";
import type { CheckRequest } from "../engine/types.js";

export const ENS_KEYS = {
  endpoint: "agent-endpoint[web]",
  signer: "hookguard:signer",
  context: "agent-context",
} as const;

export type ServiceInfo = { endpoint: string; signer?: Address; source: "ens" | "env"; ensName?: string };

export async function resolveService(ensName = process.env.HOOKGUARD_ENS_NAME ?? "hookguard.eth"): Promise<ServiceInfo> {
  const rpc = process.env.MAINNET_RPC_URL ?? (process.env.ALCHEMY_API_KEY ? `https://eth-mainnet.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY}` : undefined);
  const pc = createPublicClient({ chain: mainnet, transport: http(rpc) });
  const name = normalize(ensName);
  const [endpoint, signer] = await Promise.all([
    pc.getEnsText({ name, key: ENS_KEYS.endpoint }).catch(() => null),
    pc.getEnsText({ name, key: ENS_KEYS.signer }).catch(() => null),
  ]);
  if (endpoint) return { endpoint: endpoint.replace(/\/$/, ""), signer: (signer as Address) ?? undefined, source: "ens", ensName };
  // ENS records not published yet: allow an explicit override so local dev works
  if (process.env.HOOKGUARD_URL) return { endpoint: process.env.HOOKGUARD_URL.replace(/\/$/, ""), source: "env", ensName };
  throw new Error(`${ensName} has no ${ENS_KEYS.endpoint} text record`);
}

export function payingFetch(accountId: string, privateKey: string, keyType = "ECDSA") {
  const k = privateKey.replace(/^0x/, "");
  const pk = keyType.toUpperCase() === "ED25519" ? PrivateKey.fromStringED25519(k) : PrivateKey.fromStringECDSA(k);
  const signer = createClientHederaSigner(accountId, pk, { network: "hedera:testnet" } as any);
  const client = new x402Client().register("hedera:testnet", new ExactHederaScheme(signer));
  return wrapFetchWithPayment(fetch, client);
}

export async function checkSwap(svc: ServiceInfo, pay: typeof fetch, req: CheckRequest, log: (m: string) => void = () => {}) {
  const url = `${svc.endpoint}/v1/check/swap`;
  const probe = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
  if (probe.status === 402) log(`402 Payment Required from ${svc.endpoint}; paying over x402 on hedera:testnet`);
  const res = await pay(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`check failed ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  const hdr = res.headers.get("PAYMENT-RESPONSE") ?? res.headers.get("X-PAYMENT-RESPONSE");
  const payment = hdr ? decodePaymentResponseHeader(hdr) : null;

  const { attestation, hcs, ...payload } = body;
  const recovered = await verifyAttestation(payload, attestation);
  const signatureOk = !!recovered && (!svc.signer || recovered.toLowerCase() === svc.signer.toLowerCase());
  return { verdict: body, payment, signatureOk, recovered };
}
