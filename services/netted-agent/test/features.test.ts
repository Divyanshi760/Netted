import assert from 'node:assert/strict';
import { test } from 'node:test';
import { creditFeatures, memberFeatures } from '../src/features/member.js';
import { quoteOut, withinLiquidationImpact, createMarketHistory } from '../src/features/market.js';
import { projectSnapshot, type SnapshotMember, type SnapshotParams } from '../src/state/snapshot.js';

const A = '0x0000000000000000000000000000000000000001';
const B = '0x0000000000000000000000000000000000000002';
const C = '0x0000000000000000000000000000000000000003';
const D = '0x0000000000000000000000000000000000000004';
const contract = '0x00000000000000000000000000000000000000ff';
const hash = `0x${'0'.repeat(64)}` as const;
const lusd = (whole: number) => BigInt(whole) * 1_000_000n;
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≈ ${expected}`);

const params: SnapshotParams = [4000, 6000, 7500, 5000, 5_000_000n, 20_000_000n, 40_000_000n, 100,
  900n, 7500, 100_000n, 1_000_000n, 3400, 10n, 300, 10_000n, 64, 75n];

const member = (address: string, over: Partial<SnapshotMember> = {}): SnapshotMember => ({
  address, status: 1, joinedAt: 0n, deposit: lusd(60), creditLimit: lusd(20), outstanding: 0n, settledVolume: 0n,
  cash: lusd(5), collateralValue: lusd(50), seized: 0n, seizedAtDefault: 0n, recoveryPot: 0n, lastSwap: 0, ...over,
});

const iou = (id: bigint, debtor: string, creditor: string, remaining: bigint, dueAt: bigint) => ({
  id, debtor, creditor, original: remaining, remaining, createdAt: 0n, dueAt, defaultedAt: 0n,
  released: false, state: 1, senior: false, refHash: hash,
});

const base = {
  params, nowSec: 1000, fund: lusd(200), reserves: [lusd(2000), lusd(1700)] as [bigint, bigint],
  spot: 850_000n, vol5m: 0, drift5m: 0, round: 1n, contract, reserve: lusd(1), grace: 60, endSec: 1100,
};

test('creditFeatures: ltv, loopShare over the cleared share, repayScore with the 10/20 prior, and age', () => {
  const snapshot = projectSnapshot({
    ...base,
    members: [member(A, { settledVolume: lusd(30), outstanding: lusd(10), joinedAt: 700n })],
    // A owes 10 total: a 4-LUSD leg that clears in the A<->B cycle, and a 6-LUSD leg with no return path.
    ious: [iou(1n, A, B, lusd(4), 5000n), iou(2n, B, A, lusd(4), 5000n), iou(3n, A, D, lusd(6), 5000n)],
    defaultedVolume: new Map([[A, lusd(5)]]),
  });
  const f = creditFeatures(snapshot, snapshot.members[0]);

  assert.equal(snapshot.reduced.get(1n), lusd(4)); // the cycle leg cleared, the 6-LUSD leg did not
  assert.equal(snapshot.reduced.has(3n), false);
  close(f.ltv, 0.2);                 // 10 / 50
  close(f.loopShare, 0.4);           // 4 cancelled of 10 outstanding
  close(f.repayScore, 40 / 55);      // (30 + 10) / (30 + 5 + 20)
  assert.equal(f.defaulted, lusd(5));
  assert.equal(f.ageSec, 300);
  assert.equal(f.collateralValue, lusd(50));
  assert.equal(f.cash, lusd(5));
});

test('creditFeatures: a new member with no debt or history sits at the neutral 0.5 priors (03 §6, §16)', () => {
  const snapshot = projectSnapshot({ ...base, members: [member(A, { joinedAt: 1000n })], ious: [], defaultedVolume: new Map() });
  const f = creditFeatures(snapshot, snapshot.members[0]);
  close(f.loopShare, 0.5);   // no debt => no evidence either way
  close(f.repayScore, 0.5);  // (0 + 10) / (0 + 0 + 20)
  close(f.ltv, 0);
  assert.equal(f.ageSec, 0);
});

test('memberFeatures: dues, inflows (receivables x0.9 + forecast) and projected shortfall at 120 s and 300 s', () => {
  const built = projectSnapshot({
    ...base,
    members: [member(A, { cash: lusd(1), outstanding: lusd(10) })],
    ious: [
      iou(1n, A, B, lusd(4), 1100n),   // due +100: inside both horizons
      iou(2n, A, D, lusd(6), 1200n),   // due +200: inside 300 only
      iou(3n, C, A, lusd(5), 1050n),   // receivable due +50: inside both horizons
    ],
    defaultedVolume: new Map(),
  });
  // The tick injects the bought forecast into stress.external before features run (see policies/decide.ts).
  const snapshot = { ...built, stress: { ...built.stress, external: new Map([[A, [{ atSec: 1080, amount: lusd(2) }]]]) } };
  const { liquidity } = memberFeatures(snapshot, snapshot.members[0]);

  const [short, long] = liquidity;
  assert.equal(short.horizonSec, 120);
  assert.equal(short.dues, lusd(4));
  assert.equal(short.inflows, lusd(5) * 9n / 10n + lusd(2)); // 4.5 + 2 = 6.5 LUSD
  assert.equal(short.projectedShortfall, 0n);                // 4 - 1 - 6.5 < 0

  assert.equal(long.horizonSec, 300);
  assert.equal(long.dues, lusd(10));                         // both legs now due
  assert.equal(long.inflows, lusd(5) * 9n / 10n + lusd(2));  // same window for the inflows
  assert.equal(long.projectedShortfall, lusd(10) - lusd(1) - (lusd(5) * 9n / 10n + lusd(2))); // 2.5 LUSD
});

test('market: quoteOut uses the 0.3% constant-product fee (matches the live router)', () => {
  assert.equal(quoteOut(1_000_000n, 1_000_000n, 2_000_000n), 998_497n);
  assert.equal(quoteOut(0n, 1_000_000n, 1_000_000n), 0n);
});

test('market: withinLiquidationImpact holds a swap to 150 bps of spot', () => {
  const lcol = 1_000_000n, lusd1 = 1_000_000n;
  assert.equal(withinLiquidationImpact(7_500n, lcol, lusd1), true);
  assert.equal(withinLiquidationImpact(8_000n, lcol, lusd1), false);
});

test('market: vol5m is zero for a flat price and the std dev of log returns otherwise; drift tracks oldest to latest', () => {
  const flat = createMarketHistory();
  assert.deepEqual(flat(0, 100n), { vol5m: 0, drift5m: 0 });
  assert.deepEqual(flat(10, 100n), { vol5m: 0, drift5m: 0 });

  const moving = createMarketHistory();
  moving(0, 100n);
  close(moving(10, 110n).drift5m, 0.1);                 // one return so far: drift up, vol still 0
  const final = moving(20, 100n);
  close(final.vol5m, Math.sqrt(((Math.log(1.1)) ** 2 + (Math.log(100 / 110)) ** 2) / 2));
  close(final.drift5m, 0);                              // oldest 100 -> latest 100

  const stale = createMarketHistory();
  stale(0, 100n);
  assert.deepEqual(stale(400, 120n), { vol5m: 0, drift5m: 0 }); // the 100 sample aged out of the 5-min window
});
