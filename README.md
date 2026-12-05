# Hook Guard

Pre-swap safety check for trading agents on Uniswap v4.

Live service: [hookguard-bmqu.onrender.com](https://hookguard-bmqu.onrender.com)

An agent sends the swap it is about to make (pool key, direction, amount). Hook Guard replays it on a fork, measures what the pool's hook actually did to the money, tries to sell the output back from a fresh address, and returns `ALLOW`, `WARN` or `BLOCK` with evidence. Checks are paid per call over x402 on Hedera.

## How a check works

1. Static: decode the hook's permission bits from its address, look for proxy slots and environment opcodes.
2. Simulate the exact swap on an anvil fork through a small router that talks to the PoolManager directly. Compare what the user paid and received with the pool's own `Swap` event and with hookless v3/v4 pools for the same pair.
3. Walk the call trace: swaps on the same pool by other senders inside the transaction (sandwich from the hook), external calls from the hook.
4. Sell-back: a fresh address tries to sell the received tokens back.
5. Size probe: rerun at 10x size to catch hooks that behave differently for larger trades.
6. Sign the verdict and write its hash to a Hedera Consensus Service topic.

## Payments and identity

- `POST /v1/check/swap` answers `402` with x402 payment requirements: 0.01 testnet USDC on `hedera:testnet`, settled through the public x402.org facilitator.
- Agents find the service through [`hookguard.eth`](https://app.ens.domains/hookguard.eth) on mainnet. Three text records:
  - `agent-endpoint[web]` — `https://hookguard-bmqu.onrender.com`
  - `hookguard:signer` — `0xFD37ab0f532c5b128A9369B186DDdC66156C25ee`
  - `agent-context` — what the API does, how to call it, and how to pay
- The client resolves those records and rejects any verdict that is not signed by `hookguard:signer`. `HOOKGUARD_URL` and `HOOKGUARD_SIGNER` are only overrides for local use.
- Each verdict carries an EIP-191 signature over a canonical JSON hash.

## Proof

- Live API: [hookguard-bmqu.onrender.com](https://hookguard-bmqu.onrender.com)
- Verdict log (Hedera testnet): topic [0.0.11727563](https://hashscan.io/testnet/topic/0.0.11727563)
- Sepolia test pools, hooks and router: [`contracts/deployments/11155111.json`](contracts/deployments/11155111.json)
- Sample paid check: `F1_NoOpRug` on Sepolia returned `BLOCK`, the signature verified against `hookguard.eth`, payment `0.0.9185802@1796498689.272730181`, HCS sequence 13.

## Layout

- `contracts/` Foundry: `HGRouter` (the prober on the fork and the demo swap router) and test hooks. Everything under `src/fixtures` is deliberately malicious, testnet only.
- `engine/` fork simulator, static checks, scoring.
- `api/` HTTP API with the x402 paywall, attestations and HCS log.
- `client/` client that resolves the ENS name, pays over x402 and verifies the signature.
- `agentkit/`, `agent/` Hedera Agent Kit plugin and a demo trading agent.
- `web/` small page that runs checks on the Sepolia test pools.

## Test pools on Sepolia

| Pool | Hook behavior | Expected |
|---|---|---|
| F1 NoOpRug | takes the whole input, returns nothing | BLOCK |
| F2 SkimDelta | hidden 7% skim via afterSwap return delta | BLOCK |
| F3 FeeSpike | 40% LP fee on larger trades | BLOCK |
| F4 HoneypotSell | buying works, selling reverts | BLOCK |
| F5 CallbackReenter | hook makes an attacker sandwich the swapper | BLOCK |
| C1 ObserveOnly | counts swaps | ALLOW |
| C2 BoundedDynamicFee | dynamic fee capped at 0.30% | ALLOW |
| C3 hookless | plain pool | ALLOW |
| C4 TaxHook | disclosed 1% fee | WARN |

`npm run matrix` runs the engine on all of them.

## Setup

```
git clone --recursive https://github.com/rxdevebeo/HookGuard
cd HookGuard
cp .env.example .env   # fill in the keys
npm install
cd contracts && forge build && cd ..
npx tsx api/server.ts
```

To call the live service (`npx tsx scripts/pay-check.ts F1_NoOpRug`) you only need a Hedera agent account with testnet USDC; the client resolves `hookguard.eth` and verifies the signature itself.

Foundry (`anvil`) must be on `PATH`. Keys are read from environment variables only: `ALCHEMY_API_KEY`, `UNISWAP_API_KEY`, `HOOKGUARD_ATTEST_PRIVATE_KEY`, `HEDERA_*`.

## Limits

This is not an audit. `ALLOW` means the scenarios we ran passed on a fork at a given block. Known gaps:

- The swap is replayed through our own prober router. A hook that checks the router's codehash or address can behave well for the prober and rug swaps that come through other routers.
- The size probe only goes up to 10x the requested amount. A hook that turns hostile at a larger size, or only for certain callers (contract wallets, allowlists), can pass.
- Only this swap and one sell-back are simulated. Damage on a later swap, on removing liquidity, or after the owner flips a setting or upgrades the hook is out of scope. Upgradeable hooks are flagged by static checks, but a plain storage switch set by the owner is not.
- Tokens with transfer fees or rebasing balances can skew the measured amounts.
- A verdict is tied to the fork block it ran on. The signature covers the pool, direction, amount, hook data, block and an expiry (10 minutes by default), but the pool can change before the swap lands. Use the returned `minAmountOut`.
- The free demo endpoint is rate limited per server, not per client.

## Built with AI assistance

Much of the code was written with an AI coding assistant, working under the author's direction. The idea and the product decisions are the author's.
