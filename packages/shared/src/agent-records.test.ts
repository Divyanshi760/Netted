import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAgentContext, buildAgentCard, utf8Bytes, AGENT_CONTEXT_MAX_BYTES,
} from './agent-records.ts';

const settlement = 'eip155:296/erc20:0x0000000000000000000000000000000000b2cf75';
const netted = 'eip155:296:0x531b0Cbfa16B1509a267dEAFfB5A20ad9B04dEF0';

test('member context advertises sells + pay, but no a2a/x402', () => {
  const json = buildAgentContext({
    name: 'analyst.netted.eth', role: 'analyst',
    sells: [{ service: 'analysis', price: '10000000' }],
    pay: { assets: [settlement], schemes: ['netted-iou', 'exact'] },
    netted,
  });
  const ctx = JSON.parse(json);
  assert.equal(ctx.name, 'analyst.netted.eth');
  assert.deepEqual(ctx.sells, [{ service: 'analysis', price: '10000000' }]);
  assert.deepEqual(ctx.pay.schemes, ['netted-iou', 'exact']);
  assert.equal(ctx.netted, netted);
  assert.ok(!('a2a' in ctx), 'member must not advertise an a2a card');
  assert.ok(!('x402' in ctx), 'member must not advertise an x402 endpoint');
});

test('data context carries a2a card + x402 endpoint + priced sells', () => {
  const json = buildAgentContext({
    name: 'data.netted.eth', role: 'data',
    sells: [
      { service: 'lcol-price', price: '10000', url: 'https://edge/data/v1/lcol/price' },
      { service: 'forecast', price: '20000', url: 'https://edge/data/v1/forecast/<label>' },
    ],
    pay: { assets: [settlement], schemes: ['exact'] },
    a2a: 'https://dash/agents/data/agent-card.json',
    x402: 'https://edge/data/v1',
    netted,
  });
  const ctx = JSON.parse(json);
  assert.equal(ctx.a2a, 'https://dash/agents/data/agent-card.json');
  assert.equal(ctx.x402, 'https://edge/data/v1');
  assert.equal(ctx.sells.length, 2);
  assert.equal(ctx.pay.schemes.length, 1);
});

test('a non-trading name (editor-2) claims no sells, no pay, no payment path', () => {
  const json = buildAgentContext({
    name: 'editor-2.netted.eth', role: 'editor',
    note: 'Regrown replacement for editor.netted.eth; not joined to the contract, so it cannot trade or settle.',
    replaces: 'editor.netted.eth',
    // deliberately no sells / pay / a2a / x402
  });
  const ctx = JSON.parse(json);
  assert.equal(ctx.replaces, 'editor.netted.eth');
  assert.ok(!('sells' in ctx), 'must not advertise anything to sell');
  assert.ok(!('pay' in ctx), 'must not advertise a payment path');
  assert.ok(!('a2a' in ctx) && !('x402' in ctx));
});

test('empty sells/pay are dropped, not emitted as []/{}', () => {
  const ctx = JSON.parse(buildAgentContext({
    name: 'solver-a.netted.eth', role: 'solver-a',
    note: 'Clearing solver.', sells: [], pay: { assets: [], schemes: [] },
  }));
  assert.ok(!('sells' in ctx));
  assert.ok(!('pay' in ctx));
});

test('agent-context over 1 KB throws', () => {
  assert.throws(() => buildAgentContext({
    name: 'big.netted.eth', role: 'big', note: 'x'.repeat(1100),
  }), /over the 1024/);
});

test('a well-formed context stays within budget and round-trips as JSON', () => {
  const json = buildAgentContext({
    name: 'writer.netted.eth', role: 'writer',
    sells: [
      { service: 'report', price: '30000000' },
      { service: 'brief', price: '1000000' },
      { service: 'deep-brief', price: '10000000' },
    ],
    pay: { assets: [settlement], schemes: ['netted-iou', 'exact'] },
    netted,
  });
  assert.ok(utf8Bytes(json) <= AGENT_CONTEXT_MAX_BYTES);
  assert.doesNotThrow(() => JSON.parse(json));
});

test('agent card points supportedInterfaces at the given POST endpoint', () => {
  const card = buildAgentCard({
    name: 'data.netted.eth', description: 'x402-paid pool data and demand forecasts.',
    endpoint: 'https://edge/data/a2a',
    skills: [{ id: 'forecast', name: 'Demand forecast', description: 'Expected outside revenue.', tags: ['forecast'] }],
  }) as { version: string; supportedInterfaces: { url: string; protocolVersion: string }[] };
  assert.equal(card.version, '1.0.0');
  assert.equal(card.supportedInterfaces[0].url, 'https://edge/data/a2a');
  assert.equal(card.supportedInterfaces[0].protocolVersion, '1.0');
});
