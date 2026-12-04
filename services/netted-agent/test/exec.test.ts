import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PublicClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createChainExecution } from '../src/exec/chain.js';
import { createSimExecution, createSimAudit } from '../src/exec/sim.js';
import type { Action } from '../src/exec/adapter.js';

const member = '0x0000000000000000000000000000000000000001' as const;
const officer = '0x0000000000000000000000000000000000000002' as const;
const contract = '0x00000000000000000000000000000000000000ff' as const;
const reasonHash = `0x${'ab'.repeat(32)}` as const;
const testKey = generatePrivateKey(); // a throwaway key just to build an account; no funds, never a secret

// Each action and the contract call / sim-officer method it must map to (§13).
const cases: { action: Action; fn: string; args: unknown[]; sim: [string, ...unknown[]] }[] = [
  { action: { kind: 'credit_limit', member, limit: 25_000_000n }, fn: 'setCreditLimit', args: [member, 25_000_000n, reasonHash], sim: ['setCreditLimit', officer, member, 25_000_000n, reasonHash] },
  { action: { kind: 'status', member, status: 2 }, fn: 'setStatus', args: [member, 2, reasonHash], sim: ['setStatus', officer, member, 'AtRisk', reasonHash] },
  { action: { kind: 'bridge_loan', member, principal: 11_000_000n, durationSec: 345 }, fn: 'bridgeLoan', args: [member, 11_000_000n, 345n, reasonHash], sim: ['bridgeLoan', officer, member, 11_000_000n, 345, reasonHash] },
  { action: { kind: 'declare_default', member, iouId: 7n }, fn: 'declareDefault', args: [7n], sim: ['declareDefault', 7n] },
  { action: { kind: 'liquidation', member, lcolIn: 1_530_000_000n, minOut: 3_000_000n, deadline: 1060 }, fn: 'liquidationSwap', args: [member, 1_530_000_000n, 3_000_000n, 1060n, reasonHash], sim: ['liquidationSwap', officer, member, 1_530_000_000n, 3_000_000n, 1060, reasonHash] },
  { action: { kind: 'recovery', member }, fn: 'distributeRecovery', args: [member], sim: ['distributeRecovery', officer, member] },
  { action: { kind: 'write_off', member, iouId: 9n }, fn: 'writeOff', args: [9n], sim: ['writeOff', 9n] },
];

test('SimExecution maps every action to its SimLoop officer method, status 1/2 -> Active/AtRisk, and honours the pause guard', async () => {
  const calls: [string, ...unknown[]][] = [];
  const record = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]); return { hash: 'tx-sim' }; };
  const sim = {
    setCreditLimit: record('setCreditLimit'), setStatus: record('setStatus'), bridgeLoan: record('bridgeLoan'),
    declareDefault: record('declareDefault'), liquidationSwap: record('liquidationSwap'),
    distributeRecovery: record('distributeRecovery'), writeOff: record('writeOff'),
  } as unknown as Parameters<typeof createSimExecution>[0];
  const exec = createSimExecution(sim, officer);

  for (const { action, sim: expected } of cases) {
    const tx = await exec.execute(action, reasonHash);
    assert.equal(tx, 'tx-sim');
    assert.deepEqual(calls.at(-1), expected);
  }
  // Active maps from status 1.
  await exec.execute({ kind: 'status', member, status: 1 }, reasonHash);
  assert.deepEqual(calls.at(-1), ['setStatus', officer, member, 'Active', reasonHash]);

  // Paused: nothing is dispatched to the sim contract.
  const before = calls.length;
  await assert.rejects(exec.execute({ kind: 'recovery', member }, reasonHash, () => false), /Agent paused/);
  assert.equal(calls.length, before);
});

test('createSimAudit assigns sequential receipts, publishes the message, and enforces the single-chunk limit', async () => {
  const published: { type: string; data: Record<string, unknown> }[] = [];
  const audit = createSimAudit((type, data) => published.push({ type, data: data as Record<string, unknown> }));

  const first = await audit({ v: 1, type: 'decision', id: 'a' });
  assert.equal(first.topic, 'sim');
  assert.equal(first.sequence, '1');
  assert.match(first.transaction, /^[0-9a-f]{64}$/); // sha256 of the canonical body
  assert.equal(published.at(-1)?.type, 'audit.message');
  assert.deepEqual(published.at(-1)?.data.message, { v: 1, type: 'decision', id: 'a' });

  const second = await audit({ v: 1, type: 'exec', id: 'b' });
  assert.equal(second.sequence, '2');

  await assert.rejects(audit({ reason: 'x'.repeat(1_000) }), /single-chunk limit/);
});

test('ChainExecution maps each action to the right contract call and never writes while paused', async () => {
  const simulated: { functionName: string; args: unknown[] }[] = [];
  let estimates = 0;
  const client = {
    async simulateContract(call: { functionName: string; args: unknown[] }) { simulated.push({ functionName: call.functionName, args: call.args }); return { request: call }; },
    async estimateContractGas() { estimates++; return 100_000n; },
    async waitForTransactionReceipt() { throw new Error('should not reach the network while paused'); },
  } as unknown as PublicClient;
  const { address, execution } = createChainExecution(client, contract, testKey, 'http://127.0.0.1:0');
  assert.equal(address, privateKeyToAccount(testKey).address);

  for (const { action, fn, args } of cases) {
    // allowWrite=false aborts after the read-only simulate/estimate but before any signed write.
    await assert.rejects(execution.execute(action, reasonHash, () => false), /Agent paused/);
    assert.deepEqual(simulated.at(-1), { functionName: fn, args });
  }
  assert.equal(estimates, cases.length); // gas is estimated (read path) before the write is gated
});

test('ChainExecution surfaces a pre-write failure rather than hanging', async () => {
  const client = {
    async simulateContract() { throw new Error('rpc exploded'); },
    async estimateContractGas() { return 1n; },
    async waitForTransactionReceipt() { return { status: 'success' }; },
  } as unknown as PublicClient;
  const { execution } = createChainExecution(client, contract, testKey, 'http://127.0.0.1:0');
  await assert.rejects(execution.execute({ kind: 'recovery', member }, reasonHash, () => true), /Transaction submission failed/);
});
