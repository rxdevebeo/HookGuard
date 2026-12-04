import type { Address, Hex } from "viem";

export type PoolKey = {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
};

export type CheckRequest = {
  chainId: number;
  poolKey: PoolKey;
  zeroForOne: boolean;
  amountIn: string;
  hookData?: Hex;
  agentAddress?: Address;
};

export type Severity = "CRITICAL" | "HIGH" | "MED" | "INFO";

export type Finding = {
  id: string;
  severity: Severity;
  title: string;
  evidence?: Record<string, unknown>;
};

export type Verdict = "ALLOW" | "WARN" | "BLOCK";

export type SwapRun = {
  ok: boolean;
  revertReason?: string;
  paid: bigint;
  received: bigint;
  clIn: bigint;
  clOut: bigint;
  lpFeePips: number | null;
  hookTakeBps: number;
  gasUsed: bigint;
  foreignSwaps: { sender: Address; amount0: bigint; amount1: bigint }[];
  externalCalls: { from: Address; to: Address; selector: string; type: string }[];
  hookPmCalls: string[];
  txHash?: Hex;
};
