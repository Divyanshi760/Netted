import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterCandidates, minimumSwapOut, passesContractCaps } from '../src/policies/guardrails.js';
import { quoteOut } from '../src/features/market.js';
import { projectSnapshot, type SnapshotMember, type SnapshotParams } from '../src/state/snapshot.js';
import type { Action } from '../src/exec/adapter.js';
import type { Decision } from '../src/policies/candidates.js';

const A = '0x0000000000000000000000000000000000000001'; // Active
const B = '0x0000000000000000000000000000000000000002'; // InDefault, seized, cooldown open
const C = '0x0000000000000000000000000000000000000003'; // Exited
const E = '0x0000000000000000000000000000000000000005'; // InDefault, fully sold
const F = '0x0000000000000000000000000000000000000006'; // Active, high outstanding
const G = '0x0000000000000000000000000000000000000007'; // InDefault, cooldown not elapsed
const H = '0x0000000000000000000000000000000000000008'; // Active, small limit
const X = '0x000000000000000000000000000000000000000a';
const hash = `0x${'0'.repeat(64)}` as const;
const lusd = (whole: number) => BigInt(whole) * 1_000_000n;
const lcolReserve = 200_000_000_000n; // 2000 LCOL
const lusdReserve = 1_700_000_000n;   // 1700 LUSD

const params: SnapshotParams = [4000, 6000, 7500, 5000, 5_000_000n, 20_000_000n, 40_000_000n, 100,
  900n, 7500, 100_000n, 1_000_000n, 3400, 10n, 300, 10_000n, 64, 75n];

const member = (address: string, over: Partial<SnapshotMember>): SnapshotMember => ({
  address, status: 1, joinedAt: 0n, deposit: lusd(60), creditLimit: lusd(20), outstanding: 0n, settledVolume: 0n,
  cash: 0n, collateralValue: lusd(50), seized: 0n, seizedAtDefault: 0n, recoveryPot: 0n, lastSwap: 0, ...over,
});

const iou = (id: bigint, debtor: string, remaining: bigint, dueAt: bigint, state: number) => ({
  id, debtor, creditor: X, original: remaining, remaining, createdAt: 0n, dueAt, defaultedAt: 0n,
  released: false, state, senior: false, refHash: hash,
});

const snapshot = projectSnapshot({
  params, nowSec: 1000, fund: lusd(200), reserves: [lcolReserve, lusdReserve], spot: 850_000n, vol5m: 0, drift5m: 0,
  round: 1n, contract: '0x00000000000000000000000000000000000000ff', reserve: lusd(1), grace: 60, endSec: 1100,
  members: [
    member(A, { creditLimit: lusd(20), outstanding: lusd(10) }),
    member(B, { status: 3, collateralValue: 0n, seized: 4_500_000_000n, seizedAtDefault: 4_500_000_000n }),
    member(C, { status: 4 }),
    member(E, { status: 3, collateralValue: 0n, seized: 0n }),
    member(F, { creditLimit: lusd(20), outstanding: lusd(35) }),
    member(G, { status: 3, collateralValue: 0n, seized: 4_500_000_000n, seizedAtDefault: 4_500_000_000n, lastSwap: 1000 }),
    member(H, { creditLimit: lusd(2), outstanding: 0n }),
  ],
  ious: [
    iou(1n, A, lusd(5), 500n, 1),  // past grace: declare_default eligible
    iou(2n, A, lusd(5), 1200n, 1), // not yet past grace
    iou(3n, B, lusd(4), 400n, 4),  // B's defaulted claim
    iou(4n, C, lusd(2), 400n, 4),  // C (Exited) write-off target
  ],
  defaultedVolume: new Map(),
});

const cap = 4_500_000_000n * 3400n / 10_000n; // chunk cap = 1_530_000_000
const goodMinOut = minimumSwapOut(quoteOut(cap, lcolReserve, lusdReserve), params);
const show = (action: Action) => JSON.stringify(action, (_, v) => typeof v === 'bigint' ? v.toString() : v);
const pass = (action: Action) => assert.equal(passesContractCaps(action, snapshot), true, show(action));
const drop = (action: Action) => assert.equal(passesContractCaps(action, snapshot), false, show(action));

test('credit limits: raise within max-LTV and step pass; above max-LTV or an over-size step drop; cuts always pass', () => {
  pass({ kind: 'credit_limit', member: A, limit: lusd(25) });   // +5, step 10, under max-LTV 30
  drop({ kind: 'credit_limit', member: A, limit: lusd(35) });   // AboveMaxLtv (> 30)
  drop({ kind: 'credit_limit', member: H, limit: lusd(10) });   // StepTooLarge (+8 > step max(1,5)=5), still under max-LTV
  pass({ kind: 'credit_limit', member: H, limit: lusd(6) });    // +4 within step 5
  pass({ kind: 'credit_limit', member: A, limit: lusd(1) });    // decrease below outstanding is always allowed
  drop({ kind: 'credit_limit', member: X, limit: lusd(1) });    // unknown member
});

test('status changes are limited to Active <-> AtRisk on an active member', () => {
  pass({ kind: 'status', member: A, status: 2 });
  drop({ kind: 'status', member: B, status: 2 }); // B is InDefault
});

test('bridge loans respect the loan cap and the bridge-LTV cap', () => {
  pass({ kind: 'bridge_loan', member: A, principal: lusd(5), durationSec: 300 });
  drop({ kind: 'bridge_loan', member: A, principal: lusd(25), durationSec: 300 }); // > maxBridgeLoan 20
  drop({ kind: 'bridge_loan', member: A, principal: lusd(5), durationSec: 1000 }); // > maxBridgeDuration 900
  drop({ kind: 'bridge_loan', member: F, principal: lusd(5), durationSec: 300 });  // 35+5+fee > 37.5 bridge-LTV
});

test('declare default only after the grace period, on an open IOU', () => {
  pass({ kind: 'declare_default', member: A, iouId: 1n }); // dueAt 500 + grace 60 < now 1000
  drop({ kind: 'declare_default', member: A, iouId: 2n }); // dueAt 1200: not yet
});

test('liquidation respects the chunk cap, cooldown, slippage floor and InDefault status', () => {
  pass({ kind: 'liquidation', member: B, lcolIn: cap, minOut: goodMinOut, deadline: 1060 });
  drop({ kind: 'liquidation', member: B, lcolIn: cap + 1n, minOut: goodMinOut, deadline: 1060 }); // over chunk cap
  drop({ kind: 'liquidation', member: B, lcolIn: cap, minOut: 1n, deadline: 1060 });              // slippage floor
  drop({ kind: 'liquidation', member: G, lcolIn: cap, minOut: goodMinOut, deadline: 1060 });      // cooldown not elapsed
  drop({ kind: 'liquidation', member: A, lcolIn: cap, minOut: goodMinOut, deadline: 1060 });      // not InDefault
});

test('recovery needs a fully sold deposit or a fully funded pot; write-off needs an Exited debtor', () => {
  drop({ kind: 'recovery', member: B }); // seized > 0 and recoveryPot 0 < claims 4
  pass({ kind: 'recovery', member: E }); // fully sold (seized 0)
  pass({ kind: 'write_off', member: C, iouId: 4n }); // C is Exited, IOU Defaulted
  drop({ kind: 'write_off', member: B, iouId: 3n }); // B still InDefault
});

test('filterCandidates drops only the rejected actions and always keeps no-action candidates', () => {
  const decision: Decision = {
    kind: 'credit_limit', subject: A, inputs: {},
    candidates: [
      { id: 'too_high', action: { kind: 'credit_limit', member: A, limit: lusd(35) }, reason: 'raise past max LTV' },
      { id: 'ok', action: { kind: 'credit_limit', member: A, limit: lusd(25) }, reason: 'raise within caps' },
      { id: 'keep', reason: 'do nothing' },
    ],
  };
  assert.deepEqual(filterCandidates(decision, snapshot).candidates.map(c => c.id), ['ok', 'keep']);

  const liquidation: Decision = {
    kind: 'liquidation', subject: B, inputs: {},
    candidates: [
      { id: 'wait', reason: 'volatile' },
      { id: 'oversized', action: { kind: 'liquidation', member: B, lcolIn: cap + 1n, minOut: goodMinOut, deadline: 1060 }, reason: 'too big' },
    ],
  };
  assert.deepEqual(filterCandidates(liquidation, snapshot).candidates.map(c => c.id), ['wait']);
});
