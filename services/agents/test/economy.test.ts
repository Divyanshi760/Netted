import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { loadConfig } from '@netted/shared';
import { buyOnCredit, createCreditSeller } from '@netted/x402-iou';
import { Hono } from 'hono';
import { privateKeyToAccount } from 'viem/accounts';
import { createSimulation } from '../src/backends/sim/createSimulation.js';
import { registerControls } from '../src/economy/control.js';

const config = loadConfig({ AGENTS_URL: 'http://agents.local', INTERNAL_SECRET: 'data-agent-only' });
function setup() {
  const app = new Hono();
  const internal = new Hono();
  const controls = registerControls(app, config, 'sim', { autoTick: false, internalApp: internal });
  const post = (path: string, body: object = {}) => app.request(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const step = async (count: number) => { for (let i = 0; i < count; i++) await controls.step(); };
  return { app, internal, controls, post, step };
}

test('writer buys a whole analyst-path report through signed x402 credit and market payment waits for delivery', async () => {
  const { controls, app, post, step } = setup();
  const runtime = controls.runtime;
  assert.equal((await post('/shock/revenue', { agent: 'writer', on: false })).status, 200);
  const response = await post('/order', { service: 'report' });
  assert.equal(response.status, 200, await response.clone().text());
  const writer = (await runtime.directory.resolve('writer'))!.evm;
  const ious = await runtime.backend.getIOUs();
  assert.equal(ious.reduce((sum, iou) => sum + iou.original, 0n), 47_000_000n);
  const expenditures: Record<string, number> = { writer: 18, analyst: 7, sage: 0, render: 4, scout: 6, quant: 6, translate: 4, editor: 2 };
  for (const { label, evm } of await runtime.directory.members()) {
    assert.equal(ious.filter(({ debtor }) => debtor === evm).reduce((sum, iou) => sum + iou.original, 0n),
      BigInt(expenditures[label]) * 1_000_000n, label);
  }
  assert.equal((await runtime.backend.getMember(writer)).outstanding, 18_000_000n);
  assert.equal(await runtime.backend.lusdBalance(writer), 5_000_000n);
  assert.equal((await app.request('/state').then((r) => r.json())).pendingMarketPayments, 1);
  await step(31);
  assert.equal(await runtime.backend.lusdBalance(writer), 5_000_000n);
  await post('/shock/revenue', { agent: 'writer', on: true });
  await step(1);
  assert.equal(await runtime.backend.lusdBalance(writer), 35_000_000n);
});

test('a return-path IOU makes the buyer choose Sage, and the whole Sage recipe fits', async () => {
  const { controls, post } = setup();
  assert.equal((await post('/scenario/start', { id: 'S2', mode: 'netted', policy: 'ai' })).status, 202);
  const runtime = controls.runtime;
  const decisions: { service?: string; seller?: string }[] = [];
  runtime.economy.events.on('event', (entry) => { if (entry.type === 'purchase.decided') decisions.push(entry.data); });
  await runtime.economy.creditOrder('sage', 'writer', 'deep-brief');
  const response = await post('/order', { service: 'report' });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(decisions.find(({ service }) => service === 'analysis')?.seller, 'sage');
  const writer = (await runtime.directory.resolve('writer'))!.evm;
  const sage = (await runtime.directory.resolve('sage'))!.evm;
  assert.equal((await runtime.backend.getMember(writer)).outstanding, 20_000_000n);
  assert.equal((await runtime.backend.getMember(sage)).outstanding, 15_000_000n);
});

test('cash preflight refuses the full report without debiting inputs, while same-capital mode can sell collateral', async () => {
  const { controls, post } = setup();
  assert.equal((await post('/scenario/start', { id: 'S1', mode: 'cash', policy: 'fixed' })).status, 202);
  assert.equal((await post('/order', { service: 'report' })).status, 503);
  const writer = (await controls.runtime.directory.resolve('writer'))!.evm;
  assert.equal(await controls.runtime.backend.lusdBalance(writer), 5_000_000n);
  assert.deepEqual(await controls.runtime.backend.getIOUs(), []);
  assert.equal((await post('/scenario/reset')).status, 200);
  assert.equal((await post('/scenario/start', { id: 'S1', mode: 'cash-sell', policy: 'fixed' })).status, 202);
  const delivery = await post('/order', { service: 'report' });
  assert.equal(delivery.status, 200, await delivery.clone().text());
  assert.ok(await controls.runtime.backend.spot() < 850_000n);
  assert.deepEqual(await controls.runtime.backend.getIOUs(), []);
});

test('controls expose current state, protect schedules, and move the simulated pool toward a price shock', async () => {
  const { app, internal, post, controls, step } = setup();
  assert.equal((await post('/scenario/start', { id: 'S5', mode: 'netted', policy: 'ai' })).status, 409);
  assert.equal((await post('/scenario/start', { id: 'S2', mode: 'netted', policy: 'ai' })).status, 202);
  assert.equal((await internal.request('/internal/schedule')).status, 403);
  assert.equal((await app.request('/internal/schedule', { headers: { 'x-internal-secret': config.INTERNAL_SECRET! } })).status, 404);
  const schedule = await internal.request('/internal/schedule', { headers: { 'x-internal-secret': config.INTERNAL_SECRET! } });
  assert.equal((await schedule.json()).upcoming.length, 2);
  assert.equal(Object.hasOwn(await app.request('/state').then((r) => r.json()), 'upcoming'), false);
  assert.equal((await post('/scenario/reset')).status, 200);
  const shock = await post('/shock/price', { pct: -75 });
  assert.equal((await shock.json()).reference, '212500');
  await step(10);
  assert.ok(await controls.runtime.backend.spot() < 850_000n);
  const reset = await post('/shock/price', { reset: true });
  assert.equal((await reset.json()).reference, '850000');
});

test('scenario start schedules the first order and rejects an overlapping run', async () => {
  const { controls, post, step } = setup();
  const start = { id: 'S1', mode: 'cash', policy: 'fixed' };
  assert.equal((await post('/scenario/start', start)).status, 202);
  assert.equal((await post('/scenario/start', start)).status, 409);
  const failed = once(controls.runtime.economy.events, 'event', { signal: AbortSignal.timeout(1000) });
  await step(1);
  const [event] = await failed;
  assert.equal(event.type, 'job.failed');
  assert.equal(event.data.service, 'report');
  assert.equal(event.data.reason, 'cannot_buy_analysis');
});

test('a failed paid delivery cancels its signed IOU and a retry cannot issue another', async () => {
  const { sim, agents } = createSimulation('netted', 1);
  const buyer = agents.get('writer')!;
  const seller = agents.get('analyst')!;
  const url = 'http://agents.local/analysis';
  const asset = '0x0000000000000000000000000000000000000002';
  let fulfillable = false;
  const endpoint = createCreditSeller({
    url, name: 'analyst.netted.eth', seller: seller.evm, contract: sim.address, asset,
    price: 10_000_000n, now: () => sim.now(), product: { service: 'analysis', result: '' },
    resolveBuyer: async () => ({ address: buyer.evm, status: 'active' }),
    availableCredit: async () => sim.availableCredit(buyer.evm),
    async issue(auth, signature) {
      const { iouId, hash } = await sim.issueIOU(auth, signature);
      return { id: iouId, hash };
    },
    async prepare() {
      if (!fulfillable) throw new Error('insufficient_credit_for_inputs');
      return { deliver: async () => { throw new Error('input_failed'); }, release() {} };
    },
    cancel: async (id) => sim.cancelIOU(seller.evm, id),
  });
  let paidRequest: Request | undefined;
  const request: typeof fetch = (input, init) => {
    const incoming = new Request(input, init);
    if (incoming.headers.has('payment-signature')) paidRequest = incoming.clone();
    return endpoint(incoming);
  };
  const purchase = () => buyOnCredit(url, {
    buyer: privateKeyToAccount(buyer.privateKey), buyerEns: 'writer.netted.eth',
    seller: { label: 'analyst', name: 'analyst.netted.eth', role: 'analyst', evm: seller.evm, hederaAccount: seller.accountId,
      status: 'active', capabilities: ['analysis'], schemes: ['netted-iou'], x402Base: '' },
    contract: sim.address, asset, maxPrice: 10_000_000n, now: () => sim.now(), request,
  });
  await assert.rejects(purchase(), /cannot_fulfill/);
  assert.deepEqual(sim.getIOUs(), []);
  fulfillable = true;
  await assert.rejects(purchase(), /delivery_failed_iou_cancelled/);
  assert.deepEqual(sim.getIOUs().map((iou) => iou.state), ['Cancelled']);
  assert.equal(sim.getMember(buyer.evm).outstanding, 0n);
  assert.equal((await endpoint(paidRequest!)).status, 503);
  assert.equal(sim.getIOUs().length, 1);
});
