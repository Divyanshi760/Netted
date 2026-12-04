import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig, type FleetEntry } from '@netted/shared';
import { createDataProductsClient } from '../src/data/dataAgentClient.js';

test('forecast purchases use the ENS endpoint, cache data and log the x402 settlement', async () => {
  const seller: FleetEntry = {
    label: 'data', name: 'data.netted.eth', role: 'data', evm: '0x0000000000000000000000000000000000000001',
    hederaAccount: '0.0.102', x402Base: 'https://data.example/v1', capabilities: ['forecast', 'lcol-price'],
    status: 'active', schemes: ['exact'],
  };
  const purchases: string[] = [];
  const sales: object[] = [];
  const data = createDataProductsClient({ DATA_BUDGET_PER_HOUR: 20_000n }, {
    async members() { return []; },
    async resolve(label) { assert.equal(label, 'data'); return seller; },
  }, async (url, payTo, maximum) => {
    assert.equal(payTo, seller.hederaAccount);
    assert.equal(maximum, 20_000n);
    purchases.push(url.href);
    return { response: Response.json({ events: [{ atSec: 480, expected: '24000000' }] }),
      amount: 20_000n, transaction: '0.0.101@1.234' };
  }, async sale => { sales.push(sale); });

  const expected = [{ atSec: 480, amount: 24_000_000n }];
  assert.deepEqual(await data.forecast('render', () => true), expected);
  assert.deepEqual(await data.forecast('render', () => true), expected);
  await assert.rejects(data.price(() => true), /budget exhausted/);
  assert.deepEqual(purchases, ['https://data.example/v1/forecast/render']);
  assert.equal(sales.length, 1);
  assert.equal((sales[0] as { tx: string }).tx, '0.0.101@1.234');
});

test('the development URL accepts only loopback addresses', () => {
  assert.equal(loadConfig({ DATA_AGENT_DEV_URL: 'http://127.0.0.1:4002/v1' }).DATA_AGENT_DEV_URL,
    'http://127.0.0.1:4002/v1');
  assert.throws(() => loadConfig({ DATA_AGENT_DEV_URL: 'https://data.example/v1' }), /numeric loopback/);
});
