/**
 * Exact McNemar test on paired pass/fail outcomes.
 *
 * b = A passed, B failed. c = A failed, B passed. Under the null hypothesis the
 * discordant pairs are a fair coin, so p is two-sided binomial on min(b, c).
 */
export function mcnemarExact(b: number, c: number): number {
  if (!Number.isInteger(b) || !Number.isInteger(c) || b < 0 || c < 0) {
    throw new RangeError("discordant counts must be non-negative integers");
  }
  const n = b + c;
  if (n === 0) return 1;

  const kMax = Math.min(b, c);
  const logTwoToN = n * Math.LN2;
  let maxLog = -Infinity;
  const logs: number[] = [];
  for (let k = 0; k <= kMax; k++) {
    const logP = logChoose(n, k) - logTwoToN;
    logs.push(logP);
    if (logP > maxLog) maxLog = logP;
  }
  let sum = 0;
  for (const logP of logs) sum += Math.exp(logP - maxLog);
  const oneSided = Math.exp(maxLog) * sum;
  return Math.min(1, 2 * oneSided);
}

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

/** Lanczos log-gamma, enough precision for binomial tails. */
export function logGamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  const z = x - 1;
  let a = LANCZOS[0]!;
  const t = z + 7.5;
  for (let i = 1; i < LANCZOS.length; i++) a += LANCZOS[i]! / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

export function logChoose(n: number, k: number): number {
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}
