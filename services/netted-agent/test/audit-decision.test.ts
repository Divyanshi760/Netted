import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keccak256, stringToHex } from 'viem';
import { canonicalJson, prepareDecision } from '../src/hcs/log.js';
import { loadConfig } from '@netted/shared';
import { projectSnapshot, type SnapshotParams } from '../src/state/snapshot.js';
import { createTick, type AuditAdapter } from '../src/policies/decide.js';
import { filterCandidates } from '../src/policies/guardrails.js';

test('the reason hash commits to precisely the auditable, trimmed UTF-8 payload', () => {
  const original = { v: 1, reason: '🚀'.repeat(240), alternatives: ['x'.repeat(1000)],
    inputs: { limit: 123n, y: 2, z: 3, a: 4, b: 'x'.repeat(500) } };
  const result = prepareDecision(original);
  const submitted = canonicalJson(result.decision);
  assert.ok(Buffer.byteLength(submitted) < 1000);
  assert.equal(result.reasonHash, keccak256(stringToHex(submitted)));
  assert.equal(JSON.parse(submitted).inputs.limit, '123');
  assert.equal(JSON.parse(submitted).alternatives, undefined);
  assert.equal(original.reason, '🚀'.repeat(240));
});


const debtor = '0x0000000000000000000000000000000000000001';
const creditor = '0x0000000000000000000000000000000000000002';
const hash = `0x${'0'.repeat(64)}` as const;
const parameters: SnapshotParams = [4000, 6000, 7500, 5000, 5_000_000n, 20_000_000n, 40_000_000n, 100,
  900n, 7500, 100_000n, 1_000_000n, 3400, 10n, 300, 10_000n, 64, 75n];

test('missing credentials and quota exhaustion fall back while pause blocks officer writes', async ({ mock }) => {
  const snapshot = projectSnapshot({
    contract: creditor, reserve: 1_000_000n, grace: 60, endSec: 700, params: parameters, nowSec: 600,
    fund: 200_000_000n, spot: 850_000n, vol5m: 0, drift5m: 0, round: 1n,
    members: [{
      address: debtor, status: 1, joinedAt: 0n, deposit: 1n, creditLimit: 1_000_000n, outstanding: 1_000_000n,
      settledVolume: 0n, cash: 0n, collateralValue: 0n, seized: 0n, seizedAtDefault: 0n, recoveryPot: 0n, lastSwap: 0,
    }],
    ious: [{ id: 1n, debtor, creditor, original: 1_000_000n, remaining: 1_000_000n, dueAt: 400n,
      createdAt: 100n, defaultedAt: 0n, state: 1, senior: false, released: false, refHash: hash }],
  });
  const messages: Record<string, unknown>[] = [];
  let writes = 0;
  const submit = async (message: object) => {
    messages.push(message as Record<string, unknown>);
    return async () => ({ topic: 'test', sequence: '1', transaction: 'audit' });
  };
  const audit: AuditAdapter = Object.assign(async (message: object) => (await submit(message))(), { submit });
  const deps = {
    audit, simulated: true, publish() {},
    execution: { async execute() { assert.equal(messages.at(-1)?.type, 'decision'); writes++; return 'tx'; } },
  };
  const tick = createTick(loadConfig({ LLM_MODE: 'always' }), deps);
  await tick.run(snapshot);
  assert.equal(messages[0].llm, 'fallback');
  assert.equal(messages[1].status, 'ok');
  tick.setPaused(true);
  await tick.run(snapshot);
  assert.equal(writes, 1);           // pause blocks the officer's on-chain write
  assert.equal(messages.length, 2);  // and logs NOTHING to HCS — a paused run leaves no audit-trail noise

  const fetch = mock.method(globalThis, 'fetch', async () => new Response(null, {
    status: 429, headers: { 'retry-after': '60' },
  }));
  const quotaTick = createTick(loadConfig({ LLM_MODE: 'always', LLM_PROVIDER: 'gemini', LLM_API_KEY: 'test-key' }), deps);
  await quotaTick.run(snapshot);
  await quotaTick.run(snapshot);

  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(writes, 3);
  for (const [decision, outcome] of [[messages[2], messages[3]], [messages[4], messages[5]]]) {
    assert.equal(decision.llm, 'fallback');
    assert.equal(outcome.status, 'ok');
    assert.equal(outcome.decisionId, decision.id);
    assert.equal(outcome.reasonHash, keccak256(stringToHex(canonicalJson(decision))));
  }

  const fixed = createTick(loadConfig({ LLM_MODE: 'always', LLM_API_KEY: 'test-key' }), deps);
  fixed.setPolicy('fixed');
  const fixedSnapshot = { ...snapshot, get stress(): never { throw new Error('Fixed policy read the stress model'); } };
  await fixed.run(fixedSnapshot);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(writes, 4);
  assert.equal(messages[6].policy, 'fixed');
  assert.equal(messages[6].llm, 'none');
  assert.equal(messages[7].status, 'ok');
});

test('a paused tick submits zero HCS messages and executes nothing (no audit-trail noise)', async () => {
  const snapshot = projectSnapshot({
    contract: creditor, reserve: 1_000_000n, grace: 60, endSec: 700, params: parameters, nowSec: 600,
    fund: 200_000_000n, spot: 850_000n, vol5m: 0, drift5m: 0, round: 1n,
    members: [{
      address: debtor, status: 1, joinedAt: 0n, deposit: 1n, creditLimit: 1_000_000n, outstanding: 1_000_000n,
      settledVolume: 0n, cash: 0n, collateralValue: 0n, seized: 0n, seizedAtDefault: 0n, recoveryPot: 0n, lastSwap: 0,
    }],
    ious: [{ id: 1n, debtor, creditor, original: 1_000_000n, remaining: 1_000_000n, dueAt: 400n,
      createdAt: 100n, defaultedAt: 0n, state: 1, senior: false, released: false, refHash: hash }],
  });
  let submits = 0;
  let execs = 0;
  const submit = async () => { submits++; return async () => ({ topic: 'test', sequence: '1', transaction: 'audit' }); };
  const audit: AuditAdapter = Object.assign(async (message: object) => (await submit(message))(), { submit });
  const deps = { audit, simulated: true, publish() {}, execution: { async execute() { execs++; return 'tx'; } } };
  const tick = createTick(loadConfig({ LLM_MODE: 'off' }), deps);

  tick.setPaused(true);
  await tick.run(snapshot);
  assert.equal(submits, 0, 'a paused tick must not submit any HCS message (decision or exec)');
  assert.equal(execs, 0, 'a paused tick must not execute on-chain');

  tick.setPaused(false);
  await tick.run(snapshot);
  assert.ok(submits >= 1, 'an unpaused tick on the same state does submit a decision — proving the plan was real');
});

test('the supervised liquidation writes only a valid model choice that differs from the deterministic choice', async ({ mock }) => {
  const snapshot = projectSnapshot({
    contract: creditor, reserve: 1_000_000n, grace: 60, endSec: 700, params: parameters, nowSec: 600,
    fund: 200_000_000n, spot: 850_000n, reserves: [20_000_000_000n, 170_000_000n],
    vol5m: 0, drift5m: 0, round: 1n,
    members: [{
      address: debtor, status: 3, joinedAt: 0n, deposit: 0n, creditLimit: 0n, outstanding: 1_000_000n,
      settledVolume: 0n, cash: 0n, collateralValue: 0n, seized: 800_000_000n,
      seizedAtDefault: 800_000_000n, recoveryPot: 0n, lastSwap: 0,
    }],
    ious: [{ id: 1n, debtor, creditor, original: 1_000_000n, remaining: 1_000_000n, dueAt: 400n,
      createdAt: 100n, defaultedAt: 500n, state: 4, senior: false, released: false, refHash: hash }],
  });
  const config = loadConfig({ LLM_MODE: 'always', LLM_PROVIDER: 'gemini', LLM_API_KEY: 'test-key' });
  const messages: object[] = [];
  const submit = async (message: object) => {
    messages.push(message);
    return async () => ({ topic: 'test', sequence: String(messages.length), transaction: 'audit' });
  };
  const audit: AuditAdapter = Object.assign(async (message: object) => (await submit(message))(), { submit });
  type TickDeps = Parameters<typeof createTick>[1];
  type Comparison = Parameters<NonNullable<TickDeps['modelProof']>['observe']>[0];
  const comparisons: Comparison[] = [];
  const actions: Parameters<NonNullable<TickDeps['execution']>['execute']>[0][] = [];
  const deps: TickDeps = {
    audit, simulated: true, publish() {},
    execution: { async execute(action) { actions.push(action); return 'tx'; } },
    modelProof: { subject: debtor, observe(comparison) { comparisons.push(comparison); } },
  };
  let response: 'alternate' | 'agree' | 'unknown' | 'unavailable' = 'alternate';
  const provider = mock.method(globalThis, 'fetch', async (_url, init: RequestInit) => {
    const prompt = JSON.parse(String(init.body));
    const { candidates } = JSON.parse(prompt.messages[1].content);
    assert.equal(candidates.length, 3);
    if (response === 'unavailable') return new Response(null, { status: 429 });
    const candidateId = response === 'unknown' ? 'sell_outside_caps' : candidates[response === 'agree' ? 0 : 2].id;
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      candidateId, reason: 'Estimated proceeds and pool impact differ.', confidence: 'high',
    }) } }] });
  });

  await createTick(config, deps).run(snapshot);
  const [model] = comparisons;
  assert.equal(model.llm, 'ok');
  assert.equal(model.selected.id, model.candidates[2].id);
  assert.deepEqual(actions, [model.candidates[2].action]);
  const baseline = model.candidates[0].action;
  const alternate = model.selected.action;
  assert.ok(baseline?.kind === 'liquidation' && alternate?.kind === 'liquidation');
  assert.ok(baseline.minOut < 1_000_000n);
  assert.equal(alternate.minOut, 1_000_000n);
  assert.ok(alternate.lcolIn > baseline.lcolIn);
  assert.equal(messages.length, 2);
  assert.deepEqual(Reflect.get(messages[0], 'comparison'), {
    deterministic: model.candidates[0].id, selected: model.candidates[2].id,
  });
  assert.equal(Reflect.get(messages[1], 'reasonHash'), keccak256(stringToHex(canonicalJson(messages[0]))));

  for (const mode of ['agree', 'unknown', 'unavailable'] as const) {
    response = mode;
    await createTick(config, deps).run(snapshot);
    assert.equal(comparisons.at(-1)?.llm, mode === 'agree' ? 'ok' : 'fallback');
    assert.equal(comparisons.at(-1)?.selected.id, model.candidates[0].id);
    assert.equal(actions.length, 1);
    assert.equal(messages.length, 2);
  }

  const beyondCap = { ...model.selected, id: 'sell_outside_caps',
    action: { ...alternate, lcolIn: snapshot.members[0].seized + 1n } };
  const filtered = filterCandidates({
    subject: debtor, kind: 'liquidation', inputs: {}, candidates: [...model.candidates, beyondCap],
  }, snapshot);
  assert.deepEqual(filtered.candidates, model.candidates);

  const capped = { ...snapshot, members: snapshot.members.map(member => ({ ...member, seizedAtDefault: 0n })) };
  await createTick(config, deps).run(capped);
  assert.equal(provider.mock.callCount(), 4);
  assert.equal(actions.length, 1);

  const decisionOnly = async () => async () => { throw new Error('receipt unavailable'); };
  const unconfirmed: AuditAdapter = Object.assign(async () => {
    assert.fail('An unconfirmed decision must not produce an execution record');
  }, { submit: decisionOnly });
  response = 'alternate';
  await createTick(config, { ...deps, audit: unconfirmed }).run(snapshot);
  assert.equal(actions.length, 1);
});
