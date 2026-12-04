import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { IOU_AUTH_TYPES } from '@netted/shared';
import { zeroHash, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { IOUAuth, IOUView, MemberView } from '../src/backends/types.js';
import { createSimulation } from '../src/backends/sim/createSimulation.js';
import { LIQUIDATOR_ROLE, OFFICER_ROLE, SimLoop } from '../src/backends/sim/simLoop.js';
import { SimPool } from '../src/backends/sim/simPool.js';
import { runExperiments } from '../src/experiments/runner.js';

const fixture = JSON.parse(readFileSync(new URL('../../../packages/graph/test/fixtures/clearing-vectors.json', import.meta.url), 'utf8')) as {
  roundEndSec: number; clearSafetySec: number;
  ious: (Omit<IOUView, 'id' | 'original' | 'remaining' | 'defaultedAt' | 'released' | 'refHash'> & { id: string; remaining: string })[];
  cases: { name: string; reds: [string, string][]; defaulted: Address[]; expect: { ok: true; score: string } | { ok: false; error: string } }[];
};

for (const vector of fixture.cases) {
  test(`contract vector through simLoop: ${vector.name}`, () => {
    const ious: IOUView[] = fixture.ious.map((iou) => ({
      ...iou, id: BigInt(iou.id), original: BigInt(iou.remaining), remaining: BigInt(iou.remaining),
      defaultedAt: 0, released: iou.state !== 'Open', refHash: zeroHash,
    }));
    const members = new Map<Address, MemberView>();
    for (const address of new Set(ious.flatMap(({ debtor, creditor }) => [debtor, creditor]))) {
      members.set(address, {
        status: vector.defaulted.includes(address) ? 'InDefault' : 'Active', joinedAt: 0,
        deposit: 0n, creditLimit: 0n, settledVolume: 0n,
        outstanding: ious.filter((iou) => iou.debtor === address && iou.state === 'Open').reduce((sum, iou) => sum + iou.remaining, 0n),
      });
    }
    const sim = new SimLoop({
      initialState: { members, ious }, roundLength: fixture.roundEndSec, params: { clearSafetySec: fixture.clearSafetySec },
    });
    const reductions = vector.reds.map(([id, amount]) => ({ iouId: BigInt(id), amount: BigInt(amount) }));
    const solver = sim.createAgentAccount('solver').evm;
    if (!vector.expect.ok) {
      assert.throws(() => sim.proposeClearing(solver, 0n, reductions), { name: vector.expect.error });
      assert.deepEqual(sim.getIOUs(), ious);
      assert.equal(sim.getRound(0n).bestHash, zeroHash);
      assert.deepEqual(sim.events, []);
    } else {
      assert.equal(sim.proposeClearing(solver, 0n, reductions).score, BigInt(vector.expect.score));
      sim.clock.advance(fixture.roundEndSec);
      sim.finalizeRound(0n, reductions);
      assert.equal(sim.events.at(-1)?.name, 'ClearingApplied');
      for (const { iouId, amount } of reductions) {
        const iou = sim.getIOU(iouId);
        assert.equal(iou.remaining, iou.original - amount);
        assert.equal(iou.state, iou.remaining ? 'Open' : 'Cleared');
      }
    }
  });
}

const lusd = (amount: number) => BigInt(amount) * 1_000_000n;
const lcol = (amount: number) => BigInt(amount) * 100_000_000n;

function setup() {
  const sim = new SimLoop();
  const [a, b, c] = ['a', 'b', 'c'].map((label) => sim.createAgentAccount(label));
  for (const { evm } of [a, b, c]) {
    sim.mint('LCOL', evm, lcol(40));
    sim.approve('LCOL', evm, lcol(40));
    sim.join(evm, lcol(40));
    sim.mint('LUSD', evm, lusd(5));
    sim.approve('LUSD', evm, lusd(1000));
  }
  const sign = (auth: IOUAuth, key = a.privateKey) =>
    privateKeyToAccount(key).signTypedData({ domain: sim.domain, types: IOU_AUTH_TYPES, primaryType: 'IOUAuth', message: auth });
  const issue = async (from: typeof a, to: typeof a, amount = lusd(1), nonce = 0n) => {
    const auth = { debtor: from.evm, creditor: to.evm, amount, dueAt: 300n, refHash: zeroHash, nonce, expiry: 30n };
    return (await sim.issueIOU(auth, await sign(auth, from.privateKey))).iouId;
  };
  return { sim, a, b, c, issue, sign };
}

test('signed issuance preserves validation order and a failed issuance does not consume the nonce', async () => {
  const { sim, a, b, sign } = setup();
  const auth = { debtor: a.evm, creditor: b.evm, amount: lusd(18), dueAt: 300n, refHash: zeroHash, nonce: 7n, expiry: 30n };
  const signature = await sign(auth);
  await assert.rejects(sim.issueIOU(auth, zeroHash), { name: 'BadSignature' });
  await assert.rejects(sim.issueIOU(auth, signature), { name: 'InsufficientCredit' });
  const valid = { ...auth, amount: lusd(1) };
  const validSignature = await sign(valid);
  sim.clock.advance(30);
  const { iouId } = await sim.issueIOU(valid, validSignature);
  assert.equal(sim.getIOU(iouId).remaining, lusd(1));
  assert.equal(sim.getMember(a.evm).outstanding, lusd(1));
  await assert.rejects(sim.issueIOU(valid, validSignature), { name: 'NonceUsed' });
  sim.clock.advance();
  await assert.rejects(sim.issueIOU(valid, validSignature), { name: 'SignatureExpired' });
});

test('a proposal applies only across the round boundary, and an intervening settlement voids it', async () => {
  const { sim, a, b, c, issue } = setup();
  const ids = [await issue(a, b), await issue(b, c), await issue(c, a)];
  const reductions = ids.map((iouId) => ({ iouId, amount: lusd(1) }));
  assert.throws(() => sim.proposeClearing(a.evm, 1n, reductions), { name: 'WrongRound' });
  sim.proposeClearing(a.evm, 0n, reductions);
  assert.throws(() => sim.finalizeRound(0n, reductions), { name: 'RoundNotOver' });
  sim.clock.advance(45);
  assert.throws(() => sim.proposeClearing(a.evm, 1n, reductions), { name: 'PreviousRoundPending' });
  assert.throws(() => sim.finalizeRound(0n, []), { name: 'HashMismatch' });
  sim.settle(a.evm, ids[0], 1n);
  sim.finalizeRound(0n, reductions);
  assert.equal(sim.events.at(-1)?.name, 'ClearingVoided');
  assert.equal(sim.getIOU(ids[1]).remaining, lusd(1));
  assert.throws(() => sim.finalizeRound(0n, reductions), { name: 'AlreadyFinalized' });
  sim.clock.advance(15);
  assert.throws(() => sim.finalizeRound(0n, reductions), { name: 'RoundExpired' });
});

test('both simulated solvers submit, the winner is rewarded, and member LUSD is unchanged', async () => {
  const { sim, a, b, c, issue } = setup();
  sim.mint('LUSD', sim.admin, lusd(1));
  sim.approve('LUSD', sim.admin, lusd(1));
  sim.fundRewardPool(sim.admin, lusd(1));
  const ids = [await issue(a, b), await issue(b, c), await issue(c, a)];
  const before = [a, b, c].map(({ evm }) => sim.lusdBalance(evm));
  sim.runClearingRound();
  const proposals = sim.events.filter((event) => event.name === 'ClearingProposed');
  assert.deepEqual(proposals.map(({ args }) => args.isBest), [true, false]);
  sim.clock.advance(45);
  sim.runClearingRound();
  assert.deepEqual(ids.map((id) => sim.getIOU(id).state), ['Cleared', 'Cleared', 'Cleared']);
  assert.deepEqual([a, b, c].map(({ evm }) => sim.lusdBalance(evm)), before);
  const winner = sim.getRound(0n).bestSolver;
  assert.equal(sim.solverRewards(winner), 100_000n);
  sim.claimSolverRewards(winner);
  assert.equal(sim.lusdBalance(winner), 100_000n);
  assert.throws(() => sim.claimSolverRewards(winner), { name: 'NothingToClaim' });
});

test('withdrawal, credit steps, bridge settlement, and failed token pulls preserve the ledger', async () => {
  const { sim, a, b, issue } = setup();
  const id = await issue(a, b);
  assert.throws(() => sim.withdrawDeposit(a.evm, lcol(40)), { name: 'InsufficientCredit' });
  sim.approve('LUSD', a.evm, 0n);
  assert.throws(() => sim.settle(a.evm, id, 1n), { name: 'ERC20InsufficientAllowance' });
  assert.equal(sim.getIOU(id).remaining, lusd(1));
  assert.equal(sim.getMember(a.evm).settledVolume, 0n);
  assert.throws(() => sim.setCreditLimit(a.evm, a.evm, lusd(19)), { name: 'AccessControlUnauthorizedAccount' });
  sim.grantRole(sim.admin, OFFICER_ROLE, sim.admin);
  assert.throws(() => sim.setCreditLimit(sim.admin, a.evm, 20_400_001n), { name: 'AboveMaxLtv' });
  sim.setCreditLimit(sim.admin, a.evm, lusd(2));
  assert.throws(() => sim.setCreditLimit(sim.admin, a.evm, 7_000_001n), { name: 'StepTooLarge' });
  sim.mint('LUSD', sim.admin, lusd(20));
  sim.approve('LUSD', sim.admin, lusd(20));
  sim.seedDefaultFund(sim.admin, lusd(20));
  const bridge = sim.bridgeLoan(sim.admin, a.evm, lusd(5), 400).iouId;
  assert.equal(sim.getIOU(bridge).remaining, 5_050_000n);
  assert.equal(sim.getIOU(bridge).senior, true);
  sim.approve('LUSD', a.evm, lusd(100));
  sim.settle(a.evm, bridge, 5_050_000n);
  assert.equal(sim.defaultFund, 20_050_000n);
  assert.equal(sim.getMember(a.evm).outstanding, lusd(1));
});

test('default and recovery honor grace, liquidation chunk limits, and bridge priority', async () => {
  const { sim, a, b, issue } = setup();
  sim.grantRole(sim.admin, OFFICER_ROLE, sim.admin);
  sim.grantRole(sim.admin, LIQUIDATOR_ROLE, sim.admin);
  sim.mint('LUSD', sim.admin, lusd(20));
  sim.approve('LUSD', sim.admin, lusd(20));
  sim.seedDefaultFund(sim.admin, lusd(20));
  const junior = await issue(a, b, lusd(3));
  const senior = sim.bridgeLoan(sim.admin, a.evm, lusd(2), 300).iouId;
  sim.clock.advance(360);
  assert.throws(() => sim.declareDefault(junior), { name: 'InvalidDue' });
  sim.clock.advance();
  sim.declareDefault(junior);
  assert.equal(sim.getMember(a.evm).status, 'InDefault');
  assert.deepEqual(sim.getDefaultedDebtorIOUs(a.evm), [junior, senior]);
  assert.throws(() => sim.distributeRecovery(sim.admin, a.evm), { name: 'StillSeized' });
  assert.throws(() => sim.liquidationSwap(sim.admin, a.evm, lcol(14), 0n, sim.now()), { name: 'ChunkTooLarge' });
  const amount = lcol(7);
  assert.throws(() => sim.liquidationSwap(sim.admin, a.evm, amount, 0n, sim.now()), { name: 'SlippageTooHigh' });
  sim.liquidationSwap(sim.admin, a.evm, amount, sim.quoteOut(amount), sim.now());
  assert.throws(() => sim.liquidationSwap(sim.admin, a.evm, amount, 0n, sim.now()), { name: 'Cooldown' });
  const before = sim.lusdBalance(b.evm);
  sim.distributeRecovery(sim.admin, a.evm);
  assert.equal(sim.defaultFund, 20_020_000n);
  assert.equal(sim.lusdBalance(b.evm) - before, lusd(3));
  assert.equal(sim.getIOU(junior).remaining, 0n);
  assert.equal(sim.getIOU(senior).remaining, 0n);
  assert.equal(sim.balance('LCOL', a.evm), lcol(33));
  assert.equal(sim.getMember(a.evm).status, 'Exited');
});

test('pool fee, floor rounding and failed minimum output preserve reserves', () => {
  const pool = new SimPool(1_000_000n, 2_000_000n);
  assert.equal(pool.quote('LCOL', 1_000_000n), 998_497n);
  assert.throws(() => pool.swap('LCOL', 1_000_000n, 998_498n), { name: 'SlippageTooHigh' });
  assert.deepEqual(pool.reserves(), [1_000_000n, 2_000_000n]);
  assert.equal(pool.swap('LCOL', 1_000_000n, 998_497n), 998_497n);
  assert.deepEqual(pool.reserves(), [2_000_000n, 1_001_503n]);
});

test('sim modes start with catalog balances and equivalent collateral for cash-sell and Netted', () => {
  const cash = createSimulation('cash', 11);
  const sell = createSimulation('cash-sell', 11);
  const netted = createSimulation('netted', 11);
  const writer = cash.agents.get('writer')!.evm;
  assert.equal(netted.agents.get('writer')!.evm, writer);
  assert.equal(cash.sim.balance('LCOL', writer), 0n);
  assert.equal(sell.sim.balance('LCOL', writer), netted.sim.getMember(writer).deposit);
  assert.equal(netted.sim.availableCredit(writer), 20_400_000n);
  assert.deepEqual([cash, sell, netted].map(({ sim }) => sim.lusdBalance(writer)), [lusd(5), lusd(5), lusd(5)]);
  assert.equal(netted.sim.getMembers().length, 8);
  assert.equal(netted.sim.defaultFund, lusd(200));
});

test('experiments are deterministic and reserve seeds 11–30 for reporting', async () => {
  const scenario = {
    id: 'fixture',
    run({ sim, random, seed }: ReturnType<typeof createSimulation>) {
      assert.equal(sim.now(), 0);
      sim.clock.advance(600);
      return { jobsCompleted: seed, score: random(), noSwaps: null };
    },
  };
  const options = { scenarios: [scenario], modes: ['cash', 'netted'] as const, policies: ['fixed', 'ai'] as const };
  const tuning = await runExperiments({ ...options, phase: 'tuning' });
  const report = await runExperiments({ ...options, phase: 'report' });
  assert.equal(tuning.runs.length, 30);
  assert.equal(report.runs.length, 60);
  assert.deepEqual(tuning.seeds, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(report.seeds[0], 11);
  assert.equal(report.seeds.at(-1), 30);
  assert.equal(report.summary.fixture['netted/ai'].jobsCompleted.mean, 20.5);
  assert.equal(report.summary.fixture['netted/ai'].noSwaps, undefined);
  assert.deepEqual(await runExperiments({ ...options, phase: 'report' }), report);
});
