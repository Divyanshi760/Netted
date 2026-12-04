import { volatility, type Sample } from '@netted/shared';
import { formatUnits } from 'viem';

export function priceProduct(samples: readonly Sample[]) {
  const latest = samples.at(-1);
  if (!latest || Date.now() / 1000 - latest.t > 20) throw new Error('No fresh price data');
  const window = (seconds: number) => samples.filter(s => s.t >= latest.t - seconds);
  const lastFive = window(300);
  return { asOf: latest.t, spot: latest.spot.toString(), spotFormatted: `${formatUnits(latest.spot, 6)} LUSD/LCOL`,
    reserves: { lcol: latest.lcol.toString(), lusd: latest.lusd.toString() },
    vol: { '1m': volatility(window(60)).std, '5m': volatility(lastFive).std, '15m': volatility(window(900)).std },
    ewma5m: volatility(lastFive).ewma, drift5m: Number(latest.spot) / Number(lastFive[0].spot) - 1,
    samples: samples.slice(-60).map(s => ({ t: s.t, spot: s.spot.toString() })),
  };
}
