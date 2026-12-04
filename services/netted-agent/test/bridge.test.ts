import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runStress, type StressIOU } from '@netted/graph';
import { planBridges } from '../src/policies/bridge.js';
import { projectSnapshot, type SnapshotParams } from '../src/state/snapshot.js';

const render = '0x0000000000000000000000000000000000000001';
const quant = '0x0000000000000000000000000000000000000002';
const scout = '0x0000000000000000000000000000000000000003';
const fund = '0x0000000000000000000000000000000000000004';
const lusd = (amount: number) => BigInt(amount) * 1_000_000n;
const params: SnapshotParams = [4000, 6000, 7500, 5000, lusd(5), lusd(20), lusd(40), 100,
  900n, 7500, 100_000n, lusd(1), 3400, 10n, 300, 10_000n, 64, 75n];

function plan(nowSec: number, options: { bought: boolean; fundBalance?: bigint }) {
  const debts: StressIOU[] = [300, 320, 345].flatMap((dueAt, i) => [
    { id: BigInt(i * 2 + 1), debtor: render, creditor: quant, remaining: lusd(4), dueAt, senior: false },
    { id: BigInt(i * 2 + 2), debtor: quant, creditor: scout, remaining: lusd(3), dueAt: dueAt + 5, senior: false },
  ]);
  const snapshot = projectSnapshot({
    params, nowSec, contract: fund, reserve: lusd(1), grace: 60, endSec: nowSec + 45, round: 1n,
    fund: options.fundBalance ?? lusd(200), spot: 850_000n, vol5m: 0, drift5m: 0,
    members: [render, quant, scout].map(address => ({
      address, status: 1, joinedAt: 0n, creditLimit: lusd(15), outstanding: address === render ? lusd(12) : address === quant ? lusd(9) : 0n,
      settledVolume: 0n, cash: address === render ? lusd(2) : lusd(1), deposit: 4_500_000_000n,
      collateralValue: lusd(38), seized: 0n, seizedAtDefault: 0n, recoveryPot: 0n, lastSwap: 0,
    })),
    ious: debts.map(debt => ({ ...debt, state: 1, original: debt.remaining, createdAt: BigInt(debt.dueAt - 300),
      dueAt: BigInt(debt.dueAt), defaultedAt: 0n, released: false, refHash: `0x${'0'.repeat(64)}` })),
  });
  // An identical free estimate may inform stress, but it cannot qualify as a repayment source.
  const stress = { ...snapshot.stress, external: new Map([[render, [{ atSec: 480, amount: lusd(24) }]]]) };
  return planBridges({ ...snapshot, stress }, snapshot.members, runStress(stress), {
    lastCredit: new Map(), loans: [], waits: new Map(), lastSaleSpot: new Map(), medianVol: 0, creditTick: true,
    purchasedForecasts: new Set(options.bought ? [render] : []),
  });
}

test('S4 waits for the lead window and requires paid forecast support and fund headroom', () => {
  assert.equal(plan(179, { bought: true }).decision, undefined);
  assert.equal(plan(195, { bought: false }).decision, undefined);
  assert.equal(plan(195, { bought: true, fundBalance: lusd(60) }).decision, undefined);
  assert.equal(plan(361, { bought: true }).decision, undefined);
  const { decision, covered } = plan(195, { bought: true });
  assert.deepEqual(decision?.candidates[0].action, {
    kind: 'bridge_loan', member: render, principal: lusd(11), durationSec: 345,
  });
  assert.ok(covered.has(quant));
});
