import assert from 'node:assert/strict';
import { test } from 'node:test';
import { zeroHash, type Address } from 'viem';
import type { Projection } from '../src/indexer.js';
import { evaluateQuotes, quoteRequest } from '../src/quotes.js';

const address = (number: number) => `0x${String(number).padStart(40, '0')}` as Address;
const [writer, analyst, sage, render] = [1, 2, 3, 4].map(address);
const lusd = (value: bigint) => value * 1_000_000n;
const input = quoteRequest.parse({
  buyer: writer, dueSeconds: 300,
  candidates: [{ seller: analyst, price: '10000000' }, { seller: sage, price: '12000000' }],
});
const options = { nowSec: 100, roundEndSec: 145, safetySec: 75, balance: lusd(5n), availableCredit: lusd(20n) };
function iou(id: bigint, debtor: Address, creditor: Address, amount: bigint, dueAt = 500n): Projection['ious'][number] {
  return { id, debtor, creditor, original: amount, remaining: amount, state: 1, createdAt: 90n, dueAt, defaultedAt: 0n, released: false, refHash: zeroHash, senior: false };
}
function evaluate(ious: Projection['ious'], context = options) {
  return evaluateQuotes(input, { members: [], ious }, context);
}

test('S2 picks sage when writer has 4 LUSD free', () => {
  const result = evaluate([iou(1n, sage, writer, lusd(10n))]);
  assert.equal(result.recommended, sage);
  assert.equal(result.cheapest, analyst);
  const [loop, cash] = result.candidates;
  assert.equal(loop.newCash, lusd(2n));
  assert.equal(loop.effectiveCost, 12_020_000n);
  assert.deepEqual(loop.path, [writer, sage, writer]);
  assert.equal(cash.newCash, lusd(10n));
  assert.equal(cash.covered, lusd(4n));
  assert.equal(cash.uncovered, lusd(6n));
  assert.equal(cash.effectiveCost, 13_040_000n);
});

test('S2 picks analyst when writer has 20 LUSD cash', () => {
  const result = evaluate([iou(1n, sage, writer, lusd(10n))], { ...options, balance: lusd(20n) });
  assert.equal(result.recommended, analyst);
  assert.deepEqual(result.candidates.map(({ effectiveCost }) => effectiveCost), [10_100_000n, 12_020_000n]);
});

test('return paths can split and existing cycles cannot be counted twice', () => {
  const split = evaluate([
    iou(1n, sage, writer, lusd(3n)), iou(2n, sage, render, lusd(7n)), iou(3n, render, writer, lusd(7n)),
  ]);
  assert.equal(split.candidates.find(({ seller }) => seller === sage)?.newCash, lusd(2n));
  const existing = evaluate([iou(1n, sage, writer, lusd(10n)), iou(2n, writer, sage, lusd(10n))]);
  assert.equal(existing.candidates.find(({ seller }) => seller === sage)?.newCash, lusd(12n));
});

test('due debt reduces free cash and unaffordable quotes cannot win', () => {
  const result = evaluate([iou(1n, sage, writer, lusd(10n)), iou(2n, writer, render, lusd(2n), 150n)],
    { ...options, availableCredit: lusd(10n) });
  assert.equal(result.recommended, analyst);
  assert.equal(result.candidates.find(({ seller }) => seller === sage)?.canAfford, false);
  assert.equal(result.candidates.find(({ seller }) => seller === analyst)?.covered, lusd(2n));
});
