export interface Sample { t: number; spot: bigint; lcol: bigint; lusd: bigint }

export function volatility(samples: readonly Sample[]) {
  const changes = samples.slice(1).map((s, i) => Math.log(Number(s.spot) / Number(samples[i].spot))).filter(Number.isFinite);
  const mean = changes.reduce((sum, value) => sum + value, 0) / (changes.length || 1);
  const variance = changes.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (changes.length || 1);
  const ewma = changes.reduce((previous, value) => 0.94 * previous + 0.06 * value ** 2, 0);
  return { std: Math.sqrt(variance), ewma: Math.sqrt(ewma) };
}
