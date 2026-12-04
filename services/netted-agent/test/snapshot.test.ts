import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectSnapshot, type SnapshotMember, type SnapshotParams } from '../src/state/snapshot.js';

const A = '0x0000000000000000000000000000000000000001';
const B = '0x0000000000000000000000000000000000000002';
const C = '0x0000000000000000000000000000000000000003';
const D = '0x0000000000000000000000000000000000000004';
const contract = '0x00000000000000000000000000000000000000ff';
const hash = `0x${'0'.repeat(64)}` as const;
const lusd = (whole: number) => BigInt(whole) * 1_000_000n;

// params[7] = bridgeFeeBps, params[17] = clearSafetySec.
const params: SnapshotParams = [4000, 6000, 7500, 5000, 5_000_000n, 20_000_000n, 40_000_000n, 100,
  900n, 7500, 100_000n, 1_000_000n, 3400, 10n, 300, 10_000n, 64, 75n];

const member = (address: string, status: number, cash: bigint): SnapshotMember => ({
  address, status, joinedAt: 0n, deposit: lusd(60), creditLimit: lusd(20), outstanding: lusd(5), settledVolume: 0n,
  cash, collateralValue: lusd(50), seized: 0n, seizedAtDefault: 0n, recoveryPot: 0n, lastSwap: 0,
});

const iou = (id: bigint, debtor: string, creditor: string, remaining: bigint, dueAt: bigint, state: number, senior = false) => ({
  id, debtor, creditor, original: remaining, remaining, createdAt: 50n, dueAt, defaultedAt: 0n,
  released: false, state, senior, refHash: hash,
});

test('projectSnapshot subtracts the clearable cycle, keeps senior debt, and builds the stress input from active members only', () => {
  const snapshot = projectSnapshot({
    members: [member(A, 1, lusd(10)), member(B, 1, 0n), member(C, 1, lusd(2)), member(D, 3, 0n)],
    ious: [
      iou(1n, A, B, lusd(5), 500n, 1),          // A->B->C->A: an exactly clearable 3-cycle
      iou(2n, B, C, lusd(5), 510n, 1),
      iou(3n, C, A, lusd(5), 520n, 1),
      iou(4n, A, contract, lusd(3), 540n, 1, true), // senior bridge: never cleared, always in stress
      iou(5n, A, B, lusd(2), 500n, 2),          // Settled: excluded from `open`
      iou(6n, D, A, lusd(4), 400n, 4),          // Defaulted: excluded from `open`
    ],
    params, nowSec: 100, fund: lusd(200), reserves: [1n, 1n], spot: 850_000n, vol5m: 0, drift5m: 0, round: 7n,
    contract, reserve: lusd(1), grace: 60, endSec: 200, defaultedVolume: new Map([[D, lusd(4)]]),
  });

  // `open` is exactly the Open (state 1) IOUs; settled and defaulted ones drop out.
  assert.deepEqual(snapshot.open.map(i => i.id), [1n, 2n, 3n, 4n]);
  assert.ok(snapshot.open.every(i => i.state === 1));

  // bestClearing cancels the equal 3-cycle (non-senior only) and never touches the senior bridge.
  assert.deepEqual([...snapshot.reduced.entries()].sort((a, b) => Number(a[0] - b[0])),
    [[1n, lusd(5)], [2n, lusd(5)], [3n, lusd(5)]]);
  assert.equal(snapshot.reduced.has(4n), false);

  // Stress sees debt *after* clearing: the cancelled cycle is gone, the senior bridge remains.
  assert.deepEqual(snapshot.stress.ious.map(i => i.id), [4n]);
  assert.equal(snapshot.stress.ious[0].remaining, lusd(3));
  assert.equal(snapshot.stress.ious[0].senior, true);

  // Only Active/AtRisk members enter the stress walk; the InDefault member D is excluded.
  assert.deepEqual([...snapshot.stress.members.keys()], [A, B, C]);
  // liquid = cash - reserve, floored at 0.
  assert.equal(snapshot.stress.members.get(A)?.liquid, lusd(9));
  assert.equal(snapshot.stress.members.get(B)?.liquid, 0n);
  assert.equal(snapshot.stress.members.get(C)?.liquid, lusd(1));
  assert.equal(snapshot.stress.members.get(A)?.collateralValue, lusd(50));

  // Stress wiring that bridge sizing depends on (02 §9.1, 03 §7.4).
  assert.equal(snapshot.stress.defaultFundAddress, contract);
  assert.equal(snapshot.stress.bridgeFeeBps, BigInt(params[7]));
  assert.equal(snapshot.stress.gracePeriod, 60);

  // Scalars propagate unchanged for the downstream pure functions.
  assert.equal(snapshot.nowSec, 100);
  assert.equal(snapshot.gracePeriod, 60);
  assert.equal(snapshot.fund, lusd(200));
  assert.equal(snapshot.round, 7n);
  assert.equal(snapshot.params, params);
  assert.equal(snapshot.defaultedVolume.get(D), lusd(4));
});
