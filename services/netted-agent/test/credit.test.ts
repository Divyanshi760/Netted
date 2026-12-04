import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planCredit } from '../src/policies/credit.js';
import { boundedCreditRaise } from '../src/policies/guardrails.js';
import { projectSnapshot, type Snapshot, type SnapshotMember, type SnapshotParams } from '../src/state/snapshot.js';

const M = '0x0000000000000000000000000000000000000001';
const lusd = (n: number) => BigInt(Math.round(n * 1_000_000));
const params: SnapshotParams = [4000, 6000, 7500, 5000, 5_000_000n, 20_000_000n, 40_000_000n, 100,
  900n, 7500, 100_000n, 1_000_000n, 3400, 10n, 300, 10_000n, 64, 75n];
const base = lusd(20);     // collateralValue 50 * baseLtvBps 4000 / 10000
const maxLimit = lusd(30); // collateralValue 50 * maxLtvBps 6000 / 10000

const common = {
  params, fund: lusd(200), reserves: [lusd(2000), lusd(1700)] as [bigint, bigint], spot: 850_000n, vol5m: 0,
  drift5m: 0, round: 1n, contract: '0x00000000000000000000000000000000000000ff', reserve: lusd(1), grace: 60,
  endSec: 1100, ious: [], defaultedVolume: new Map<string, bigint>(),
};
const member = (over: Partial<SnapshotMember>): SnapshotMember => ({
  address: M, status: 1, joinedAt: 0n, deposit: lusd(60), creditLimit: base, outstanding: 0n, settledVolume: 0n,
  cash: lusd(5), collateralValue: lusd(50), seized: 0n, seizedAtDefault: 0n, recoveryPot: 0n, lastSwap: 0, ...over,
});
function decide(nowSec: number, over: Partial<SnapshotMember>, opts: { uncovered?: boolean; cascadeSize?: number } = {}) {
  const snapshot: Snapshot = projectSnapshot({ ...common, nowSec, members: [member(over)] });
  return { snapshot, m: snapshot.members[0], decision: planCredit(snapshot, snapshot.members[0], opts) };
}
const change = (d: ReturnType<typeof decide>['decision']) => {
  const c = d!.candidates[0];
  assert.ok(c.action && c.action.kind === 'credit_limit');
  return c;
};

test('a new member with no history is never raised above base (seasoning gate, 03 §7.1 §16)', () => {
  // settledVolume 0 and age 0: not seasoned, so the raise branch is closed even though the
  // scored target sits above base. Sitting at base with no risk => no change.
  assert.equal(decide(1000, { creditLimit: base, settledVolume: 0n, joinedAt: 1000n }).decision, undefined);
});

test('a seasoned, low-risk member is raised one guardrailed step toward its scored target', () => {
  const { m, decision } = decide(1000, { creditLimit: base, settledVolume: lusd(30), joinedAt: 400n });
  assert.ok(decision);
  const target = (decision.inputs as { target: bigint }).target;
  const limit = change(decision).action!.limit;
  assert.ok(target > base, 'a low-risk seasoned member targets above base');
  assert.equal(limit, lusd(25.05));                       // grounded value for these inputs
  assert.equal(limit, boundedCreditRaise(m, target, params)); // exactly one capped step toward target
  assert.ok(limit > m.creditLimit && limit <= maxLimit);
});

test('a member at 95% of its base limit with no risk signal is not cut (03 §16)', () => {
  // old 19 (= 95% of base 20), no risk: target is floored at base, so neither the cut nor the
  // (seasoning-gated) raise branch fires -> no decision.
  assert.equal(decide(1000, { creditLimit: lusd(19), settledVolume: 0n, joinedAt: 1000n }).decision, undefined);
});

test('an uncovered shortfall cuts the limit hard to the outstanding balance', () => {
  const { decision } = decide(1000, { creditLimit: base, outstanding: lusd(4) }, { uncovered: true });
  assert.ok(decision);
  assert.equal(decision.close, false);
  const candidate = change(decision);
  assert.equal(candidate.action!.limit, lusd(4));         // min(old, outstanding)
  assert.match(candidate.reason, /uncovered shortfall/i);
});

test('a risk signal with a target well below the limit cuts to that target', () => {
  // AtRisk (status 2) sets risk, so the base floor is lifted; high utilisation (ltv 0.6) and a
  // non-looping debt drive the scored target far below the old limit, triggering a cut-to-target.
  const { m, decision } = decide(1000, {
    status: 2, creditLimit: lusd(30), outstanding: lusd(30), settledVolume: lusd(30), joinedAt: 400n,
  });
  assert.ok(decision);
  const target = (decision.inputs as { target: bigint }).target;
  const limit = change(decision).action!.limit;
  assert.equal(limit, target);                 // cut-to-target path
  assert.equal(limit, lusd(12.895));           // grounded value
  assert.ok(limit < m.creditLimit);
});

test('a member that is not Active or AtRisk gets no credit decision', () => {
  assert.equal(decide(1000, { status: 3 }).decision, undefined); // InDefault
  assert.equal(decide(1000, { status: 4 }).decision, undefined); // Exited
});
