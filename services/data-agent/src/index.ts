import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { loadConfig } from '@netted/shared';
import { createDataMessageAgent } from '@netted/shared/a2a';
import { startService } from '@netted/shared/service';
import { createExactPaywall, PAYMENT_REQUIRED_HEADER } from '@netted/x402-iou';
import { streamSSE } from 'hono/streaming';
import { createSampler } from './sampler.js';
import { createForecastProducts, labels } from './forecast.js';
import { price } from './pricing.js';
import { priceProduct } from './volatility.js';

const config = loadConfig();
const { LUSD_TOKEN_ID: asset } = config;
const root = fileURLToPath(new URL('../../../', import.meta.url));
let paywall: ReturnType<typeof createExactPaywall> | undefined;
// Env-first (production / Render): DATA_AGENT_ACCOUNT_ID + DATA_AGENT_KEY. Fall back to the
// gitignored keys file only for local dev, so nothing on Render depends on data/agents.json.
let account: { accountId: string; privateKey: string } | undefined;
if (config.DATA_AGENT_ACCOUNT_ID && config.DATA_AGENT_KEY) {
  account = { accountId: config.DATA_AGENT_ACCOUNT_ID, privateKey: config.DATA_AGENT_KEY };
} else {
  try {
    account = JSON.parse(readFileSync(resolve(root, config.AGENT_KEYS_FILE), 'utf8')).data;
  } catch {
    account = undefined;
  }
}
if (account && asset) {
  paywall = createExactPaywall({ accountId: account.accountId, key: account.privateKey, asset }, config.HEDERA_MIRROR_URL);
} else {
  console.error('Data agent account unavailable (set DATA_AGENT_ACCOUNT_ID + DATA_AGENT_KEY); paid routes will return 503');
}

const sampler = createSampler(config);
const forecasts = createForecastProducts(config);
const events = new EventEmitter().setMaxListeners(0);
let revenue = 0n;
const paid = (request: Request, price: bigint, data: () => Promise<unknown>) => {
  if (!paywall) return Response.json({ error: 'Payments unavailable' }, { status: 503 });
  return paywall(request, price, data, (sale) => {
    revenue += BigInt(sale.amount);
    events.emit('sale', { type: 'data.sold', source: 'data-agent', ts: Date.now(),
      data: { ...sale, endpoint: new URL(request.url).pathname } });
  });
};

startService('data-agent', 4002, (app) => {
  if (config.FEATURE_A2A) {
    const base = (config.PUBLIC_DATA_AGENT_URL ?? config.DATA_AGENT_URL).replace(/\/$/, '');
    const agent = createDataMessageAgent({
      name: 'Netted data agent', description: 'x402-paid pool data and demand forecasts.',
      endpoint: `${base}/a2a`,
      skills: [
        { id: 'lcol-price', name: 'LCOL price', description: 'Pool price and volatility.', tags: ['price'] },
        { id: 'forecast', name: 'Demand forecast', description: 'Expected outside revenue.', tags: ['forecast'] },
      ],
      async execute(input) {
        if (!input || typeof input !== 'object') throw new Error('Expected a data object');
        const { service, label } = input as { service?: unknown; label?: unknown };
        let path: string;
        let amount: bigint;
        if (service === 'lcol-price') { path = '/v1/lcol/price'; amount = price.spot; }
        else if (service === 'forecast' && label === undefined) { path = '/v1/forecast'; amount = price.bulk; }
        else if (service === 'forecast' && typeof label === 'string' && labels.includes(label)) {
          path = `/v1/forecast/${label}`; amount = price.forecast;
        }
        else throw new Error('Unknown data product');
        const challenge = await paid(new Request(base + path), amount, async () => { throw new Error('Payment required'); });
        const header = challenge.headers.get(PAYMENT_REQUIRED_HEADER);
        if (challenge.status !== 402 || !header) throw new Error('Data payment unavailable');
        return JSON.parse(Buffer.from(header, 'base64').toString());
      },
    });
    app.get('/.well-known/agent-card.json', () => agent.card());
    app.post('/a2a', c => agent.rpc(c.req.raw));
  }

  app.get('/health', c => c.json({ ok: !!paywall, samples: sampler.samples.length, lastSample: sampler.samples.at(-1)?.t ?? null, revenue: revenue.toString() }));
  app.get('/events', c => streamSSE(c, async stream => {
    const listener = (sale: object) => { void stream.writeSSE({ event: 'data.sold', data: JSON.stringify(sale) }).catch(() => stream.abort()); };
    events.on('sale', listener);
    stream.onAbort(() => { events.off('sale', listener); });
    try {
      while (!stream.aborted) {
        await stream.write(': heartbeat\n\n');
        await stream.sleep(15_000);
      }
    } finally { events.off('sale', listener); }
  }));
  app.get('/v1/lcol/price', c => paid(c.req.raw, price.spot, async () => priceProduct(sampler.samples)));
  app.get('/v1/forecast/:label', c => {
    const label = c.req.param('label');
    if (!labels.includes(label)) return c.json({ error: 'Unknown member' }, 404);
    return paid(c.req.raw, price.forecast, () => forecasts.single(label));
  });
  app.get('/v1/forecast', c => paid(c.req.raw, price.bulk, forecasts.bulk));
});
sampler.start();
