# Hook Guard

Pre-swap safety check for trading agents on Uniswap v4.

An agent sends the swap it is about to make (pool key, direction, amount). Hook Guard replays it on a fork, measures what the pool's hook actually did to the money, tries to sell the output back from a fresh address, and returns `ALLOW`, `WARN` or `BLOCK` with evidence. Checks are paid per call over x402 on Hedera.

Work in progress for ETHGlobal Agentic Markets.

## Layout

- `contracts/` Foundry project: `HGRouter` (swaps straight against the PoolManager, also used as the prober on the fork) and test hooks. Everything under `src/fixtures` is deliberately malicious, testnet only.

## Setup

```
git clone --recursive https://github.com/rxdevebeo/HookGuard
cd HookGuard/contracts && forge build
```

Copy `.env.example` to `.env` and fill it in.

## Built with AI assistance

Much of the code was written with an AI coding assistant, working under the author's direction. The idea and the product decisions are the author's.
