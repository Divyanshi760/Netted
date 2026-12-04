import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeFunctionData } from 'viem';
import { RESOLVER_ABI, dnsEncode } from '@netted/shared';
import { createWriteQueue } from '../src/queue.js';
import { buildSetTextCalls } from '../src/writer.js';
import type { MemberRecords } from '../src/sync.js';

const INTERVAL = 180;
const base = (over: Partial<MemberRecords> = {}): MemberRecords =>
  ({ status: 'active', creditLimit: 100_000_000n, outstanding: 0n, deposit: 0n, updatedAt: 1000, ...over });

function makeQueue() {
  let t = 1000;
  const q = createWriteQueue({ numericIntervalSec: INTERVAL, now: () => t });
  return { q, advance: (s: number) => { t += s; }, at: () => t };
}

test('throttle: 5 rapid sub-10% numeric changes produce one write, latest value wins', () => {
  const { q, advance } = makeQueue();
  q.seed('a.netted.eth', base());
  for (const c of [100_100_000n, 100_200_000n, 100_300_000n, 100_400_000n, 100_500_000n]) {
    q.offerEvent('a.netted.eth', base({ creditLimit: c }));
  }
  assert.equal(q.next('normal'), null); // sub-tolerance, interval not elapsed
  advance(INTERVAL);
  const w = q.next('normal');
  assert.ok(w);
  assert.equal(w!.records.creditLimit, 100_500_000n); // drop-stale: newest only
  q.confirm('a.netted.eth');
  assert.equal(q.next('normal'), null); // nothing left
});

test('a >10% numeric move writes early, without waiting for the interval', () => {
  const { q } = makeQueue();
  q.seed('a.netted.eth', base());
  q.offerEvent('a.netted.eth', base({ creditLimit: 120_000_000n })); // +20%
  const w = q.next('normal');
  assert.ok(w);
  assert.equal(w!.records.creditLimit, 120_000_000n);
});

test('a status change writes immediately', () => {
  const { q } = makeQueue();
  q.seed('a.netted.eth', base());
  q.offerEvent('a.netted.eth', base({ status: 'in_default' }));
  const w = q.next('normal');
  assert.ok(w);
  assert.equal(w!.records.status, 'in_default');
});

test('status write jumps ahead of 8 queued numeric writes', () => {
  const { q } = makeQueue();
  for (let i = 0; i < 8; i++) {
    q.seed(`n${i}.netted.eth`, base());
    q.offerEvent(`n${i}.netted.eth`, base({ creditLimit: 200_000_000n })); // early
  }
  q.seed('status.netted.eth', base());
  q.offerEvent('status.netted.eth', base({ status: 'in_default' }));
  const w = q.next('normal');
  assert.equal(w!.name, 'status.netted.eth');
  assert.equal(w!.records.status, 'in_default');
});

test('no retry: a failed write drops its keys and is not re-queued', () => {
  const { q } = makeQueue();
  q.seed('a.netted.eth', base());
  q.offerEvent('a.netted.eth', base({ creditLimit: 200_000_000n }));
  assert.ok(q.next('normal'));
  q.fail('a.netted.eth');
  assert.equal(q.next('normal'), null); // dropped, not retried
});

test('status-only guard flushes status but holds numerics until normal', () => {
  const { q } = makeQueue();
  q.seed('a.netted.eth', base());
  q.offerEvent('a.netted.eth', base({ status: 'in_default', creditLimit: 200_000_000n }));
  const w = q.next('status-only');
  assert.ok(w);
  assert.equal(w!.records.status, 'in_default');
  assert.equal(w!.records.creditLimit, undefined); // numeric withheld under guard
  q.confirm('a.netted.eth');
  assert.equal(q.next('status-only'), null);
  const w2 = q.next('normal');
  assert.equal(w2!.records.creditLimit, 200_000_000n); // released once balance recovers
});

test('multicall inner calls equal the individual setText encodings', () => {
  const name = 'a.netted.eth';
  const values = { 'netted.status': 'active', 'netted.creditLimit': '100.5' };
  const expected = Object.entries(values).map(([key, value]) =>
    encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(name), key, value] }));
  assert.deepEqual(buildSetTextCalls(name, values), expected);
});
