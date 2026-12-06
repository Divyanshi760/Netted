/**
 * Unit tests for the pure parts of join-as-agent.ts. No live transactions, no chain, no network.
 *   node --import tsx --test scripts/join-as-agent.test.ts
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertPhaseBEnv, buildPublicConfig, estimateBaselineCredit, formatUnits, parseArgs,
  CASH_LUSD, DEPOSIT_LCOL, PRIVILEGED_ENV,
} from './join-as-agent.ts';

const PUBLIC_ENV = {
  NETTED_CONTRACT: '0x531b0Cbfa16B1509a267dEAFfB5A20ad9B04dEF0',
  LUSD_EVM: '0x0000000000000000000000000000000000b2cf75',
  LUSD_TOKEN_ID: '0.0.11718517',
  LCOL_EVM: '0x0000000000000000000000000000000000b2cf76',
  PUBLIC_EDGE_URL: 'https://netted-edge.onrender.com/',
} as const;

test('estimateBaselineCredit: 10 LCOL at 0.85 LUSD, 40% LTV → 3.4 LUSD', () => {
  // spot = 850000 (0.85 LUSD, 6dp) per 1 LCOL; baseLtv = 4000 bps
  assert.equal(estimateBaselineCredit(DEPOSIT_LCOL, 850_000n, 4000n), 3_400_000n);
  // a round 1.00 LUSD/LCOL and 50% → half the deposit value
  assert.equal(estimateBaselineCredit(10n * 10n ** 8n, 1_000_000n, 5000n), 5_000_000n);
  // zero spot → zero credit (no divide-by-zero)
  assert.equal(estimateBaselineCredit(DEPOSIT_LCOL, 0n, 4000n), 0n);
});

test('formatUnits: base-unit formatting matches token decimals', () => {
  assert.equal(formatUnits(CASH_LUSD, 6), '1');
  assert.equal(formatUnits(DEPOSIT_LCOL, 8), '10');
  assert.equal(formatUnits(3_400_000n, 6), '3.4');
  assert.equal(formatUnits(10_000n, 6), '0.01');
  assert.equal(formatUnits(0n, 6), '0');
});

test('parseArgs: dry-run is the default; --execute/--go opt in', () => {
  assert.deepEqual(parseArgs([]), { label: 'outsider', execute: false });
  assert.deepEqual(parseArgs(['--execute']), { label: 'outsider', execute: true });
  assert.deepEqual(parseArgs(['--go']), { label: 'outsider', execute: true });
  assert.deepEqual(parseArgs(['--label', 'alice']), { label: 'alice', execute: false });
  assert.deepEqual(parseArgs(['--label=bob', '--execute']), { label: 'bob', execute: true });
  assert.throws(() => parseArgs(['--label', 'Bad Label']), /Invalid --label/);
  assert.throws(() => parseArgs(['--nope']), /Unknown argument/);
});

test('buildPublicConfig: returns public values only, no keys, trailing slash stripped', () => {
  const cfg = buildPublicConfig({ ...PUBLIC_ENV, SEPOLIA_RPC_URL: 'https://sepolia.example', ENS_PARENT: 'netted.eth' });
  assert.equal(cfg.contract, PUBLIC_ENV.NETTED_CONTRACT);
  assert.equal(cfg.lusdTokenId, '0.0.11718517'); // the x402 exact `asset` (token id, not EVM address)
  assert.equal(cfg.edgeUrl, 'https://netted-edge.onrender.com'); // slash stripped
  assert.equal(cfg.sepoliaRpcUrl, 'https://sepolia.example');
  assert.equal(cfg.ensParent, 'netted.eth');
  // No operator secret ever ends up in the public config object.
  for (const name of PRIVILEGED_ENV) assert.ok(!(name in cfg), `public config leaked ${name}`);
});

test('buildPublicConfig: throws when a required public value is missing', () => {
  assert.throws(() => buildPublicConfig({ ...PUBLIC_ENV, NETTED_CONTRACT: undefined }), /NETTED_CONTRACT/);
  assert.throws(() => buildPublicConfig({ ...PUBLIC_ENV, LUSD_TOKEN_ID: undefined }), /LUSD_TOKEN_ID/);
  assert.throws(() => buildPublicConfig({ ...PUBLIC_ENV, PUBLIC_EDGE_URL: undefined }), /PUBLIC_EDGE_URL/);
});

test('assertPhaseBEnv: refuses when INTERNAL_SECRET or any operator key is present', () => {
  assert.throws(() => assertPhaseBEnv({ INTERNAL_SECRET: 'x' }), /INTERNAL_SECRET/);
  assert.throws(() => assertPhaseBEnv({ DEPLOYER_KEY: '0xabc' }), /DEPLOYER_KEY/);
  assert.throws(() => assertPhaseBEnv({ NETTED_AGENT_KEY: '0xabc' }), /NETTED_AGENT_KEY/);
  assert.throws(() => assertPhaseBEnv({ SEPOLIA_OWNER_KEY: '0xabc' }), /SEPOLIA_OWNER_KEY/);
  assert.throws(() => assertPhaseBEnv({ DATA_AGENT_KEY: '0xabc' }), /DATA_AGENT_KEY/);
});

test('assertPhaseBEnv: passes on a clean environment (empty strings ignored)', () => {
  assert.doesNotThrow(() => assertPhaseBEnv({ PATH: '/usr/bin', HOME: '/home/x' }));
  assert.doesNotThrow(() => assertPhaseBEnv({ DEPLOYER_KEY: '', INTERNAL_SECRET: '' }));
});
