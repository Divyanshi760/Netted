import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bridgeEffect, cascade, pDefault, peakDeficit, runStress, type StressInput } from '../src/index.js';

const render = '0x0000000000000000000000000000000000000001';
const quant = '0x0000000000000000000000000000000000000002';
const scout = '0x0000000000000000000000000000000000000003';
const fund = '0x0000000000000000000000000000000000000004';
const lusd = (whole: number) => BigInt(whole) * 100_000_000n;

const s4: StressInput = {
  nowSec: 195,
  gracePeriod: 60,
  defaultFundAddress: fund,
  members: new Map([
    [render, { liquid: lusd(1), collateralValue: lusd(38) }],
    [quant, { liquid: 0n, collateralValue: lusd(34) }],
    [scout, { liquid: lusd(7), collateralValue: lusd(34) }],
  ]),
  ious: [300, 320, 345].flatMap((dueAt, i) => [
    { id: BigInt(i * 2), debtor: render, creditor: quant, remaining: lusd(4), dueAt, senior: false },
    { id: BigInt(i * 2 + 1), debtor: quant, creditor: scout, remaining: lusd(3), dueAt: dueAt + 5, senior: false },
  ]),
  external: new Map([[render, [{ atSec: 480, amount: lusd(24) }]]]),
};

test('S4 sizes the bridge across all deadlines and requires a repayment inflow', () => {
  assert.deepEqual(cascade(s4, render).members, [quant]);
  assert.equal(peakDeficit(s4, render, 540), lusd(11));
  assert.deepEqual(bridgeEffect(s4, render, lusd(11), 540), {
    pDefaultBefore: 1,
    pDefaultAfter: 0,
    cascadeAvoided: [quant],
    repaid: true,
  });
  assert.equal(bridgeEffect({ ...s4, external: new Map() }, render, lusd(11), 540).repaid, false);
});

test('an inflow after a deadline cannot prevent a default in the same bucket', () => {
  const input = { ...s4, ious: s4.ious.slice(0, 2) };
  const withRevenue = (atSec: number) => runStress({
    ...input,
    external: new Map([[render, [{ atSec, amount: lusd(3) }]]]),
  });
  assert.deepEqual(withRevenue(360).defaults, []);
  assert.deepEqual(withRevenue(361).defaults, [
    { member: render, atSec: 360 },
    { member: quant, atSec: 365 },
  ]);
});

test('a member whose receivables arrive in time never defaults', () => {
  // quant holds no cash of its own; it can only pay scout out of render's payment.
  // render pays on time (payAt = dueAt - 30 = 270), so quant's receivable lands
  // before quant's own deadline and the chain clears with no default.
  const chain: StressInput = {
    nowSec: 100,
    gracePeriod: 60,
    members: new Map([
      [render, { liquid: lusd(4), collateralValue: lusd(10) }],
      [quant, { liquid: 0n, collateralValue: lusd(10) }],
      [scout, { liquid: 0n, collateralValue: lusd(10) }],
    ]),
    ious: [
      { id: 1n, debtor: render, creditor: quant, remaining: lusd(4), dueAt: 300, senior: false },
      { id: 2n, debtor: quant, creditor: scout, remaining: lusd(4), dueAt: 320, senior: false },
    ],
    external: new Map(),
  };
  assert.deepEqual(runStress(chain).defaults, []);
  assert.equal(pDefault(chain, quant), 0);

  // With no cash anywhere and render's inflow arriving only at t=500 (past both
  // deadlines), quant defaults because the receivable comes after its deadline.
  const late: StressInput = {
    ...chain,
    members: new Map([...chain.members].map(([member, view]) => [member, { ...view, liquid: 0n }])),
    external: new Map([[render, [{ atSec: 500, amount: lusd(4) }]]]),
  };
  assert.deepEqual(runStress(late).defaults, [
    { member: render, atSec: 360 },
    { member: quant, atSec: 380 },
  ]);
  assert.equal(pDefault(late, quant), 1);
});

test('recovery with only a senior claim pays the fund first', () => {
  const result = runStress({
    ...s4,
    ious: [{ id: 1n, debtor: render, creditor: fund, remaining: lusd(40), dueAt: 300, senior: true }],
    external: new Map(),
    liquidationHaircut: 0,
  });
  assert.equal(result.lossByCreditor.get(fund), lusd(1));
});
