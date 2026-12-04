import { parseAbi, type Address, type PublicClient } from 'viem';
import { BPS } from '../config.js';

const pairAbi = parseAbi([
  'function token0() view returns (address)',
  'function getReserves() view returns (uint112, uint112, uint32)',
]);

export function createPoolReader(client: PublicClient, pair: Address, lcol: Address) {
  let lcolFirst: boolean | undefined;
  return async (blockNumber?: bigint): Promise<readonly [bigint, bigint]> => {
    const args = { address: pair, abi: pairAbi, blockNumber } as const;
    const [[a, b], token0] = await Promise.all([
      client.readContract({ ...args, functionName: 'getReserves' }),
      lcolFirst === undefined ? client.readContract({ ...args, functionName: 'token0' }) : undefined,
    ]);
    if (token0) lcolFirst = token0.toLowerCase() === lcol.toLowerCase();
    return lcolFirst ? [a, b] : [b, a];
  };
}

export function quoteOut(input: bigint, lcol: bigint, lusd: bigint) {
  return input * 997n * lusd / (lcol * 1000n + input * 997n);
}

export function withinLiquidationImpact(input: bigint, lcol: bigint, lusd: bigint) {
  const output = quoteOut(input, lcol, lusd);
  return (lusd - output) * lcol * BPS >= lusd * (lcol + input) * 9850n;
}

export function createMarketHistory() {
  const history: { t: number; spot: bigint }[] = [];
  return (nowSec: number, spot: bigint) => {
    if (history.at(-1)?.t !== nowSec) history.push({ t: nowSec, spot });
    while (history.length && history[0].t < nowSec - 300) history.shift();
    const returns = history.slice(1).map((sample, i) => Math.log(Number(sample.spot) / Number(history[i].spot))).filter(Number.isFinite);
    const mean = returns.reduce((a, b) => a + b, 0) / (returns.length || 1);
    const vol5m = Math.sqrt(returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length || 1));
    const drift5m = history[0]?.spot > 0n ? Number(spot) / Number(history[0].spot) - 1 : 0;
    return { vol5m, drift5m };
  };
}
