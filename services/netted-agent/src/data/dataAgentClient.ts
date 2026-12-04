import { createEnsFleetDirectory, type Config, type FleetDirectory } from '@netted/shared';
import { createExactBuyer } from '@netted/x402-iou';
import { createPublicClient, http } from 'viem';
import { sepolia } from 'viem/chains';
import { z } from 'zod';

const forecastSchema = z.object({ events: z.array(z.object({
  atSec: z.number().int(), expected: z.string().regex(/^\d+$/),
})) });
const priceSchema = z.object({ vol: z.object({ '5m': z.number().finite().nonnegative() }), drift5m: z.number().finite() });

export function createDataClient(config: Config, log: (sale: object) => Promise<unknown>) {
  const { NETTED_AGENT_ACCOUNT_ID: accountId, NETTED_AGENT_KEY: key, LUSD_TOKEN_ID: asset, SEPOLIA_RPC_URL } = config;
  if (!accountId || !key || !asset || !SEPOLIA_RPC_URL) return;
  if (config.DATA_AGENT_DEV_URL && (config.PUBLIC_DATA_AGENT_URL || config.PUBLIC_NETTED_AGENT_URL || config.PUBLIC_AGENTS_URL)) {
    throw new Error('DATA_AGENT_DEV_URL cannot be used with public service URLs');
  }
  const buyer = createExactBuyer({ accountId, key, asset });
  const fleet = createEnsFleetDirectory({
    parent: config.ENS_PARENT,
    client: createPublicClient({ chain: sepolia, transport: http(SEPOLIA_RPC_URL, { timeout: 4_000, retryCount: 0 }) }),
  });
  return createDataProductsClient(config, fleet, buyer, log);
}

export function createDataProductsClient(
  config: Pick<Config, 'DATA_AGENT_DEV_URL' | 'DATA_BUDGET_PER_HOUR'>,
  fleet: Pick<FleetDirectory, 'members' | 'resolve'>,
  buyer: ReturnType<typeof createExactBuyer>,
  log: (sale: object) => Promise<unknown>,
) {
  const cache = new Map<string, { expires: number; data: unknown }>();
  const spend: { at: number; amount: bigint }[] = [];
  async function buy(path: string, price: bigint, allowWrite: () => boolean) {
    const now = Date.now();
    const cached = cache.get(path);
    if (cached && cached.expires > now) return cached.data;
    if (!allowWrite()) throw new Error('Data purchases paused');
    const seller = await fleet.resolve('data');
    if (!seller?.hederaAccount) return;
    const endpoint = config.DATA_AGENT_DEV_URL ?? seller.x402Base;
    if (!endpoint) throw new Error('Data endpoint missing from ENS');
    const base = new URL(endpoint);
    const url = new URL(base.href.replace(/\/$/, '') + '/' + path);
    // Check after discovery so concurrent requests cannot both reserve the same balance.
    const purchaseAt = Date.now();
    while (spend.length && spend[0].at <= purchaseAt - 3_600_000) spend.shift();
    if (!allowWrite()) throw new Error('Data purchases paused');
    if (spend.reduce((sum, sale) => sum + sale.amount, price) > config.DATA_BUDGET_PER_HOUR) {
      throw new Error('Data purchase budget exhausted');
    }
    const reservation = { at: purchaseAt, amount: price };
    spend.push(reservation);
    const sale = await buyer(url, seller.hederaAccount, price, allowWrite);
    reservation.amount = sale.amount;
    void log({ v: 1, type: 'data_cost', ts: Math.floor(now / 1000), endpoint: path,
      amount: sale.amount.toString(), tx: sale.transaction }).catch(() => console.error('Data purchase audit failed'));
    const data: unknown = await sale.response.json();
    cache.set(path, { expires: Date.now() + 60_000, data });
    return data;
  }
  return {
    members: fleet.members,
    reset() { spend.length = 0; cache.clear(); },
    async forecast(label: string, allowWrite: () => boolean) {
      const response = forecastSchema.parse(await buy(`forecast/${encodeURIComponent(label)}`, 20_000n, allowWrite));
      return response.events.map(event => ({ atSec: event.atSec, amount: BigInt(event.expected) }));
    },
    async price(allowWrite: () => boolean) {
      const response = priceSchema.parse(await buy('lcol/price', 10_000n, allowWrite));
      return { vol5m: response.vol['5m'], drift5m: response.drift5m };
    },
  };
}
