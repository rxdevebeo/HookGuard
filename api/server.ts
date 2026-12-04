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
import { BadRequest, safeError, validate } from "./validate.js";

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
app.set("trust proxy", 1);
app.use(express.json({ limit: "16kb" }));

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
        resource: `${PUBLIC_URL}/v1/check/swap`,
        description: "Simulate a Uniswap v4 swap on a fork and return a signed ALLOW/WARN/BLOCK verdict",
        mimeType: "application/json",
      },
    },
    resourceServer,
  ),
);

const VERDICT_TTL_S = Number(process.env.HG_VERDICT_TTL_S ?? 600);
const MAX_QUEUE = Number(process.env.HG_MAX_QUEUE ?? 4);
let queued = 0;

class Busy extends Error {}

async function runCheck(req: CheckRequest, opts: { hcs?: boolean } = {}) {
  if (queued >= MAX_QUEUE) throw new Busy("server is busy, retry in a few seconds");
  queued++;
  let result;
  try {
    result = await check(req);
  } finally {
    queued--;
  }
  const now = Math.floor(Date.now() / 1000);
  const signed = { ...result, issuedAt: now, validUntil: now + VERDICT_TTL_S };
  const attestation = await attest(signed, ENS_NAME);
  let hcs: any = null;
  if (TOPIC && opts.hcs !== false) {
    const msg = JSON.stringify({
      v: 1, chainId: req.chainId, hook: req.poolKey.hooks, poolId: result.sim.poolId, verdict: result.verdict,
      score: result.score, block: result.sim.block, hash: attestation.payloadHash,
    });
    try {
      const r = await submitToTopic(TOPIC, msg);
      hcs = { ...r, hashscan: `https://hashscan.io/testnet/topic/${TOPIC}` };
    } catch (e: any) {
      hcs = { topicId: TOPIC, error: safeError(e) };
    }
  }
  const out = { ...signed, attestation, hcs };
  recent.unshift({ at: new Date().toISOString(), hook: req.poolKey.hooks, chainId: req.chainId, verdict: result.verdict, score: result.score, hash: attestation.payloadHash, hcs });
  recent.length = Math.min(recent.length, 200);
  return out;
}

app.post("/v1/check/swap", async (req, res) => {
  let parsed: CheckRequest;
  try {
    parsed = validate(req.body);
  } catch (e: any) {
    return res.status(400).json({ error: e instanceof BadRequest ? e.message : "bad request" });
  }
  try {
    res.json(await runCheck(parsed));
  } catch (e: any) {
    if (e instanceof Busy) return res.status(503).json({ error: e.message });
    res.status(500).json({ error: safeError(e) });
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
  let amountIn = "1000000000000000000";
  if (req.body?.amountIn !== undefined) {
    try {
      amountIn = validate({ ...req.body, poolKey: f.poolKey, zeroForOne: f.zeroForOne, chainId: 11155111 }).amountIn;
    } catch (e: any) {
      return res.status(400).json({ error: e instanceof BadRequest ? e.message : "bad request" });
    }
  }
  if (Date.now() - lastDemo < 10_000) return res.status(429).json({ error: "demo is rate limited, try again in a few seconds" });
  lastDemo = Date.now();
  try {
    // the free demo does not write to the HCS log, so anyone can spam it without costing the service HBAR
    const out = await runCheck({ chainId: 11155111, poolKey: f.poolKey as any, zeroForOne: f.zeroForOne, amountIn }, { hcs: false });
    res.json({ ...out, demo: "unpaid demo path; agents use POST /v1/check/swap with x402" });
  } catch (e: any) {
    if (e instanceof Busy) return res.status(503).json({ error: e.message });
    res.status(500).json({ error: safeError(e) });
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
