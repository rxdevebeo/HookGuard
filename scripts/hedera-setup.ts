import "dotenv/config";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { associateUsdc, createTopic } from "../api/hedera.js";

const cfgPath = "config/hedera-testnet.json";
const cfg = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, "utf8")) : {};

const tokens = await (await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${process.env.HEDERA_SERVICE_ACCOUNT_ID}/tokens?token.id=0.0.429274`)).json();
if (!tokens.tokens?.length) console.log("associate USDC:", await associateUsdc());
else console.log("USDC already associated");

if (!cfg.verdictTopic) {
  cfg.verdictTopic = await createTopic("Hook Guard verdict log v1");
  console.log("created topic", cfg.verdictTopic);
}
cfg.payTo = process.env.HEDERA_SERVICE_ACCOUNT_ID;
cfg.asset = "0.0.429274";
writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");
process.exit(0);
