import type { Finding, Severity, Verdict } from "./types.js";

export const T = {
  hookTake: { med: 50, high: 300, critical: 500 },
  fee: { med: 100, high: 1000, critical: 2500 },
  refDev: { med: 100, high: 500, critical: 2500 },
  divergenceBps: 100,
  gasHigh: 1_500_000n,
  sizeMultiplier: 10n,
};

const W: Record<Severity, number> = { CRITICAL: 60, HIGH: 30, MED: 10, INFO: 0 };

export function grade(bps: number, t: { med: number; high: number; critical: number }): Severity | null {
  if (bps >= t.critical) return "CRITICAL";
  if (bps >= t.high) return "HIGH";
  if (bps >= t.med) return "MED";
  return null;
}

export function score(findings: Finding[]): { verdict: Verdict; score: number } {
  const s = Math.min(100, findings.reduce((a, f) => a + W[f.severity], 0));
  const has = (sev: Severity) => findings.some((f) => f.severity === sev);
  let verdict: Verdict = "ALLOW";
  if (has("CRITICAL") || s >= 70) verdict = "BLOCK";
  else if (has("HIGH") || has("MED") || s >= 20) verdict = "WARN";
  return { verdict, score: s };
}
