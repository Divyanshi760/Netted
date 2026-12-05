import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { loadConfig } from '@netted/shared';
import { keccak256, stringToHex } from 'viem';
import type { SimLoop } from '../src/backends/sim/simLoop.js';
import { registerControls } from '../src/economy/control.js';

const baseEnv = { AGENTS_URL: 'http://agents.local', FORECAST_NOISE_PCT: '0', FORECAST_MISS_PROB: '0' };
const config = loadConfig(baseEnv);

/** Drives a scenario to its `scenario.ended` marker, collecting HCS audit messages and economy events. */
async function driveScenario(id: 'S3' | 'S4', policy: 'ai' | 'fixed', overrides: Record<string, string> = {}) {
  const app = new Hono();
  const controls = registerControls(app, loadConfig({ ...baseEnv, ...overrides }), 'sim', { autoTick: false });
  const response = await app.request('/scenario/start', {
    method: 'POST', body: JSON.stringify({ id, mode: 'netted', policy, seed: 11 }),
  });
  assert.equal(response.status, 202);
  const runtime = controls.runtime;
  const sim = runtime.backend as SimLoop;
  const messages: Record<string, unknown>[] = [];
  const events: { type: string; data: Record<string, unknown> }[] = [];
  let ended = false;
  runtime.economy.events.on('event', event => {
    events.push({ type: event.type, data: event.data as Record<string, unknown> });
    if (event.type === 'audit.message') messages.push(event.data.message as Record<string, unknown>);
    if (event.type === 'scenario.ended') ended = true;
  });
  for (let i = 0; i < 2_000 && !ended; i++) await controls.step();
  controls.stop();
  await runtime.economy.stop();
  assert.ok(ended, `${id} ${policy} did not finish`);
  const named = (await runtime.directory.members());
  const role = (label: string) => named.find(m => m.label === label)!.evm;
  const chain = (name: string) => sim.events.filter(event => event.name === name);
  const creditorLoss = chain('IOUWrittenOff').reduce((sum, event) => sum + (event.args.remaining as bigint), 0n)
    + sim.getIOUs().filter(iou => iou.state === 'Defaulted').reduce((sum, iou) => sum + iou.remaining, 0n);
  return { sim, messages, events, role, chain, creditorLoss };
}

/** Re-derives each exec's reasonHash from its audited decision (03 §11, §17). */
function assertReasonHashParity(messages: Record<string, unknown>[]) {
  const decisions = messages.filter(message => message.type === 'decision');
  const outcomes = messages.filter(message => message.type === 'exec');
  assert.ok(decisions.length > 0);
  for (const decision of decisions) {
    const outcome = outcomes.find(message => message.decisionId === decision.id);
    assert.ok(outcome, `decision ${decision.id} has no exec message`);
    assert.equal(outcome.reasonHash, keccak256(stringToHex(JSON.stringify(decision))));
    assert.ok(messages.indexOf(decision) < messages.indexOf(outcome), 'decision must be logged before its exec');
  }
}

test('S4 forecasts fund a bridge and its emitted hash identifies the audited decision', async () => {
  const app = new Hono();
  const controls = registerControls(app, config, 'sim', { autoTick: false });
  const response = await app.request('/scenario/start', {
    method: 'POST', body: JSON.stringify({ id: 'S4', mode: 'netted', policy: 'ai', seed: 11 }),
  });
  assert.equal(response.status, 202);
  const runtime = controls.runtime;
  const sim = runtime.backend as SimLoop;
  const messages: Record<string, unknown>[] = [];
  runtime.economy.events.on('event', event => {
    if (event.type === 'audit.message') messages.push(event.data.message as Record<string, unknown>);
  });
  while (sim.now() < 720) await controls.step();
  controls.stop();
  const bridges = sim.events.filter(event => event.name === 'BridgeLoanIssued');
  assert.equal(bridges.length, 1);
  assert.equal(bridges[0].args.principal, 11_000_000n);
  const bridgeIOU = bridges[0].args.iouId as bigint;
  const paid = sim.getIOU(bridgeIOU);
  assert.equal(paid.senior, true);
  assert.equal(paid.original, 11_110_000n);
  assert.equal(paid.remaining, 0n);
  assert.equal(paid.state, 'Settled');
  assert.equal(sim.events.filter(event => event.name === 'DefaultDeclared').length, 0);
  const decision = messages.find(m => m.kind === 'bridge_loan');
  assert.ok(decision);
  assert.match(String(decision.reason), /purchased forecast/);
  assert.equal((decision.inputs as { principal: string }).principal, '11000000');
  assert.ok(BigInt((decision.inputs as { benefit: string }).benefit) > 0n);
  assert.equal(bridges[0].args.reasonHash, keccak256(stringToHex(JSON.stringify(decision))));
  assert.ok(messages.some(m => m.type === 'exec' && m.decisionId === decision.id && m.status === 'ok'));
});

test('S4 fixed policy executes and audits defaults, maximum chunks, and recovery', async () => {
  const app = new Hono();
  const controls = registerControls(app, config, 'sim', { autoTick: false });
  const response = await app.request('/scenario/start', {
    method: 'POST', body: JSON.stringify({ id: 'S4', mode: 'netted', policy: 'fixed', seed: 11 }),
  });
  assert.equal(response.status, 202);
  const runtime = controls.runtime;
  const sim = runtime.backend as SimLoop;
  const messages: Record<string, unknown>[] = [];
  runtime.economy.events.on('event', event => {
    if (event.type === 'audit.message') messages.push(event.data.message as Record<string, unknown>);
    assert.notEqual(event.type, 'data.sold');
  });
  while (sim.now() < 720) await controls.step();
  controls.stop();

  const defaults = sim.events.filter(event => event.name === 'DefaultDeclared');
  assert.equal(defaults.length, 2);
  assert.equal(sim.events.filter(event => ['CreditLimitSet', 'BridgeLoanIssued'].includes(event.name)).length, 0);

  const decisions = messages.filter(message => message.type === 'decision');
  const outcomes = messages.filter(message => message.type === 'exec');
  assert.equal(decisions.length, outcomes.length);
  assert.ok(decisions.every(message => message.policy === 'fixed' && message.llm === 'none'));
  for (const decision of decisions) {
    const outcome = outcomes.find(message => message.decisionId === decision.id);
    assert.equal(outcome?.status, 'ok');
    assert.equal(outcome.reasonHash, keccak256(stringToHex(JSON.stringify(decision))));
    assert.ok(messages.indexOf(decision) < messages.indexOf(outcome));
  }
  const kinds = messages.filter(message => message.type === 'decision').map(message => message.kind);
  assert.ok(kinds.every(kind => kind === 'declare_default' || kind === 'liquidation' || kind === 'recovery' || kind === 'write_off'));
  for (const { args } of defaults) {
    assert.equal(typeof args.seized, 'bigint');
    const member = args.member;
    const swaps = sim.events.filter(event => event.name === 'SwapExecuted' && event.args.member === member);
    const cap = args.seized * sim.params.maxChunkBps / 10_000n;
    let remaining = args.seized;
    for (const swap of swaps) {
      const chunk = remaining < cap ? remaining : cap;
      assert.equal(swap.args.lcolIn, chunk);
      remaining -= chunk;
      assert.ok(outcomes.some(message => message.reasonHash === swap.args.reasonHash));
    }
    assert.equal(remaining, 0n);
    const recovery = decisions.find(message => message.kind === 'recovery' && message.subject === member);
    assert.ok(recovery);
    assert.equal((recovery.inputs as { seized: string }).seized, '0');
  }
});

test('S3 ai covers the default by selling only what is needed; fixed dumps the deposit and loses more', async () => {
  const ai = await driveScenario('S3', 'ai');
  const fixed = await driveScenario('S3', 'fixed');
  const render = ai.role('render');

  // Both policies see render default exactly once (declared by the officer after grace).
  assert.equal(ai.chain('DefaultDeclared').length, 1);
  assert.equal(fixed.chain('DefaultDeclared').length, 1);
  assert.equal(ai.chain('DefaultDeclared')[0].args.member, render);

  // The AI cut credit as soon as the shortfall had no repayment source, so it refused the later orders.
  assert.ok(ai.chain('CreditLimitSet').some(event => (event.args.newLimit as bigint) < (event.args.oldLimit as bigint)),
    'AI should cut at least one credit limit in S3');
  assert.ok(ai.events.filter(event => event.type === 'scenario.order_failed' && event.data.service === 'charts').length >= 1,
    'cutting credit makes the AI miss charts orders (03 §7.1, the honest trade-off)');
  assert.equal(fixed.chain('CreditLimitSet').length, 0, 'the fixed baseline never changes a credit limit');

  // Covered default: the AI sells only part of the seized deposit and the contract returns the rest (03 §7.5, 01 §8.8).
  const seized = ai.chain('DefaultDeclared')[0].args.seized as bigint;
  const aiSold = ai.chain('SwapExecuted').reduce((sum, event) => sum + (event.args.lcolIn as bigint), 0n);
  assert.ok(aiSold > 0n && aiSold < seized, `AI should sell only part of ${seized} seized, sold ${aiSold}`);
  assert.equal(ai.sim.seized(render), 0n);
  assert.equal(ai.sim.balance('LCOL', render), seized - aiSold, 'unsold collateral is returned to the member wallet');
  assert.equal(ai.sim.getMember(render).status, 'Exited');

  // The fixed baseline sells the whole deposit at the maximum chunk every cooldown.
  const fixedSold = fixed.chain('SwapExecuted').reduce((sum, event) => sum + (event.args.lcolIn as bigint), 0n);
  assert.equal(fixedSold, fixed.chain('DefaultDeclared')[0].args.seized as bigint);
  assert.ok(fixed.chain('SwapExecuted').length > ai.chain('SwapExecuted').length);

  // The point of S3: the AI contains creditor loss, the fixed rule realises it after the crash.
  assert.equal(ai.creditorLoss, 0n);
  assert.ok(fixed.creditorLoss > 0n, 'fixed writes off the shortfall after the 75% crash');
  assert.ok(ai.creditorLoss < fixed.creditorLoss);

  // §17: every on-chain action carries its decision's reasonHash, in both policies.
  assertReasonHashParity(ai.messages);
  assertReasonHashParity(fixed.messages);
});

test('the kill switch previews decisions while blocking chain and HCS writes', async () => {
  const paused = await driveScenario('S3', 'ai', { AGENT_PAUSED: 'true' });

  const officerEvents = ['CreditLimitSet', 'StatusChanged', 'BridgeLoanIssued', 'SwapExecuted',
    'DefaultDeclared', 'RecoveryDistributed', 'IOUWrittenOff'];
  const writes = paused.sim.events.filter(event => officerEvents.includes(event.name));
  assert.equal(writes.length, 0, 'a paused officer sends no transactions (03 §10 kill switch)');

  assert.ok(paused.events.some(event => event.type === 'decision.made' && event.data.kind === 'declare_default'),
    'the officer still previews its decision about the unpaid IOU while paused');
  assert.equal(paused.messages.length, 0, 'the pause blocks HCS writes');
});
