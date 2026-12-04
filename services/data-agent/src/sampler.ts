import type { Config, Sample } from '@netted/shared';
import { createPublicClient, http, parseAbi, type Address } from 'viem';
import { hederaTestnet } from 'viem/chains';

export function createSampler(config: Config) {
  const { LCOL_LUSD_PAIR: pair, LCOL_EVM: lcol } = config;
  const client = createPublicClient({ chain: hederaTestnet, transport: http(config.HEDERA_RPC_URL, { timeout: 5_000, retryCount: 0 }) });
  const abi = parseAbi(['function token0() view returns (address)', 'function getReserves() view returns (uint112, uint112, uint32)']);
  const samples: Sample[] = [];
  let lcolFirst: boolean | undefined;
  async function sample() {
    if (!pair || !lcol) return;
    const read = { address: pair as Address, abi } as const;
    try {
      lcolFirst ??= (await client.readContract({ ...read, functionName: 'token0' })).toLowerCase() === lcol.toLowerCase();
      const [a, b] = await client.readContract({ ...read, functionName: 'getReserves' });
      const [lcolReserve, lusd] = lcolFirst ? [a, b] : [b, a];
      if (!lcolReserve || !lusd) return;
      const t = Math.floor(Date.now() / 1000);
      samples.push({ t, spot: lusd * 100_000_000n / lcolReserve, lcol: lcolReserve, lusd });
      while (samples.length && samples[0].t < t - 1800) samples.shift();
    } finally {
      setTimeout(() => { void sample().catch(() => {}); }, config.PRICE_SAMPLE_MS).unref();
    }
  }

  return { samples, start: () => { void sample().catch(() => {}); } };
}
