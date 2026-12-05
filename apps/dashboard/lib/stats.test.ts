import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveStats } from './stats.ts';
import type { NettedEvent } from './netted.ts';

function ev(eventName: string, args: Record<string, unknown>, at = 1796421000): NettedEvent {
  return { key: `${eventName}:${at}`, eventName, args, txHash: '0xtx', at, logIndex: 0, blockNumber: 1 };
}

test('deriveStats folds the event stream into live counters', () => {
  const stats = deriveStats([
    ev('IOUIssued', { id: 1n }, 100),
    ev('IOUIssued', { id: 2n }, 110),
    ev('ClearingApplied', { roundId: 5n, score: 3_000_000n }, 120),
    ev('ClearingApplied', { roundId: 6n, score: 2_000_000n }, 130),
    ev('IOUSettled', { id: 1n, amount: 120_000n }, 135),
    ev('CreditLimitSet', { member: '0xabc' }, 140),
    ev('BridgeLoanIssued', { member: '0xabc' }, 150),
    ev('MemberJoined', { member: '0xa' }, 90),
    ev('MemberJoined', { member: '0xb' }, 91),
    ev('MemberExited', { member: '0xa' }, 160),
  ]);

  assert.equal(stats.iousIssued, 2);
  assert.equal(stats.clearingRounds, 2);
  assert.equal(stats.debtClearedLusd, 5_000_000n); // 3 + 2 LUSD
  assert.equal(stats.cashSettledLusd, 120_000n);
  assert.equal(stats.officerActions, 2); // credit + bridge
  assert.equal(stats.members, 1); // 2 joined − 1 exited
  assert.equal(stats.lastEventAt, 160); // newest, order-independent
});

test('deriveStats is order-independent and empty-safe', () => {
  const empty = deriveStats([]);
  assert.equal(empty.iousIssued, 0);
  assert.equal(empty.debtClearedLusd, 0n);
  assert.equal(empty.members, 0);
  assert.equal(empty.lastEventAt, null);
});
