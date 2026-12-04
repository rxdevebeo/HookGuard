import "dotenv/config";
import express from "express";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { check } from "../engine/check.js";
import { attest, signer } from "./attest.js";
import { submitToTopic } from "./hedera.js";
import type { CheckRequest } from "../engine/types.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hcfg = JSON.parse(readFileSync(path.join(ROOT, "config/hedera-testnet.json"), "utf8"));
const PORT = Number(process.env.PORT ?? 8787);
const PRICE = process.env.HOOKGUARD_PRICE ?? "$0.01";
const NETWORK = "hedera:testnet";
const TOPIC = process.env.HCS_TOPIC_ID ?? hcfg.verdictTopic;
const ENS_NAME = process.env.HOOKGUARD_ENS_NAME ?? "hookguard.eth";
const PUBLIC_URL = process.env.PUBLIC_URL ?? `http://localhost:${PORT}`;
const FACILITATOR = process.env.X402_FACILITATOR_URL ?? "https://x402.org/facilitator";

const app = express();
app.use(express.json({ limit: "64kb" }));

const recent: any[] = [];

const resourceServer = new x402ResourceServer(new HTTPFacilitatorClient({ url: FACILITATOR })).register(
  NETWORK,
  new ExactHederaScheme({ defaultAssets: { [NETWORK]: { asset: hcfg.asset, decimals: 6 } } as any }),
);

app.use(
  paymentMiddleware(
    {
      "POST /v1/check/swap": {
        accepts: { scheme: "exact", network: NETWORK, payTo: hcfg.payTo, price: PRICE, maxTimeoutSeconds: 120 },
        description: "Simulate a Uniswap v4 swap on a fork and return a signed ALLOW/WARN/BLOCK verdict",
        mimeType: "application/json",
      },
    },
    resourceServer,
  ),
);

function validate(b: any): CheckRequest {
  const addr = /^0x[0-9a-fA-F]{40}$/;
  const k = b?.poolKey;
  if (!k || ![k.currency0, k.currency1, k.hooks].every((a) => addr.test(a))) throw new Error("poolKey with currency0, currency1, hooks required");
  if (!Number.isInteger(k.fee) || !Number.isInteger(k.tickSpacing)) throw new Error("poolKey.fee and tickSpacing must be integers");
  if (typeof b.zeroForOne !== "boolean") throw new Error("zeroForOne must be boolean");
  if (!/^\d+$/.test(String(b.amountIn)) || BigInt(b.amountIn) === 0n) throw new Error("amountIn must be a positive integer string (raw units)");
  return {
    chainId: Number(b.chainId ?? 11155111), poolKey: k, zeroForOne: b.zeroForOne, amountIn: String(b.amountIn),
    hookData: b.hookData, agentAddress: b.agentAddress && addr.test(b.agentAddress) ? b.agentAddress : undefined,
  };
}

async function runCheck(req: CheckRequest) {
  const result = await check(req);
  const attestation = await attest(result, ENS_NAME);
  let hcs: any = null;
  if (TOPIC) {
    const msg = JSON.stringify({
      v: 1, chainId: req.chainId, hook: req.poolKey.hooks, poolId: result.sim.poolId, verdict: result.verdict,
      score: result.score, block: result.sim.block, hash: attestation.payloadHash,
    });
    try {
      const r = await submitToTopic(TOPIC, msg);
      hcs = { ...r, hashscan: `https://hashscan.io/testnet/topic/${TOPIC}` };
    } catch (e: any) {
      hcs = { topicId: TOPIC, error: String(e?.message ?? e).slice(0, 200) };
    }
  }
  const out = { ...result, attestation, hcs };
  recent.unshift({ at: new Date().toISOString(), hook: req.poolKey.hooks, chainId: req.chainId, verdict: result.verdict, score: result.score, hash: attestation.payloadHash, hcs });
  recent.length = Math.min(recent.length, 200);
  return out;
}

app.post("/v1/check/swap", async (req, res) => {
  let parsed: CheckRequest;
  try {
    parsed = validate(req.body);
  } catch (e: any) {
    return res.status(400).json({ error: e.message });
  }
  try {
    res.json(await runCheck(parsed));
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e).slice(0, 500) });
  }
});

// free demo path for the web page: only our Sepolia fixture pools, rate limited
const fixtures = JSON.parse(readFileSync(path.join(ROOT, "contracts/deployments/11155111.json"), "utf8"));
const fixturePools = Object.entries(fixtures)
  .filter(([k, v]) => /^[CF]\d_/.test(k) && typeof v === "string" && v.includes(","))
  .map(([name, v]) => {
    const [hooks, fee, tickSpacing] = String(v).split(",");
    return {
      name,
      poolKey: { currency0: fixtures.currency0, currency1: fixtures.currency1, fee: Number(fee), tickSpacing: Number(tickSpacing), hooks },
      zeroForOne: fixtures.currency0.toLowerCase() === fixtures.HGA.toLowerCase(),
    };
  });
let lastDemo = 0;

app.get("/v1/fixtures", (_req, res) => res.json({ chainId: 11155111, tokens: { HGA: fixtures.HGA, HGB: fixtures.HGB }, pools: fixturePools }));

app.post("/v1/demo/check", async (req, res) => {
  const f = fixturePools.find((p) => p.name === req.body?.name);
  if (!f) return res.status(400).json({ error: "unknown fixture pool" });
  if (Date.now() - lastDemo < 10_000) return res.status(429).json({ error: "demo is rate limited, try again in a few seconds" });
  lastDemo = Date.now();
  try {
    const out = await runCheck({ chainId: 11155111, poolKey: f.poolKey as any, zeroForOne: f.zeroForOne, amountIn: String(req.body?.amountIn ?? "1000000000000000000") });
    res.json({ ...out, demo: "unpaid demo path; agents use POST /v1/check/swap with x402" });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e).slice(0, 500) });
  }
});

app.get("/.well-known/hookguard.json", (_req, res) => {
  res.json({
    name: "Hook Guard",
    version: "0.1.0",
    ensName: ENS_NAME,
    endpoint: PUBLIC_URL,
    checks: { "POST /v1/check/swap": { price: PRICE, network: NETWORK, asset: hcfg.asset, payTo: hcfg.payTo, protocol: "x402 v2 exact" } },
    chains: [11155111, 1],
    attestationSigner: signer().address,
    verdictTopic: TOPIC,
    facilitator: FACILITATOR,
    disclaimer: "Not an audit. ALLOW means the tested scenarios passed on a fork at the given block.",
  });
});

app.get("/v1/health", (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));

app.get("/v1/verdicts", (_req, res) => res.json(recent.slice(0, 50)));
app.get("/v1/verdicts/:hook", (req, res) =>
  res.json(recent.filter((r) => r.hook.toLowerCase() === req.params.hook.toLowerCase())));

app.use(express.static(path.join(ROOT, "web")));

app.listen(PORT, () => console.log(`hook guard api on :${PORT} (facilitator ${FACILITATOR}, topic ${TOPIC})`));
