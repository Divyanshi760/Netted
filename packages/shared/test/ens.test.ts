import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ENS_CHAIN_ID, ERC8004_IDENTITY_REGISTRY_SEPOLIA, erc7930, agentRegistrationKey,
} from '../src/ens.js';

// The single normative vector published in ENSIP-25: the ERC-8004 registry on Ethereum
// mainnet (chain id 1) at 0x8004A169FB4a3325136EB29fA0ceB6D2e539a432.
const MAINNET_REGISTRY = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
const MAINNET_VECTOR = '0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432';

test('erc7930 reproduces the ENSIP-25 mainnet vector exactly', () => {
  assert.equal(erc7930(1, MAINNET_REGISTRY), MAINNET_VECTOR);
});

test('erc7930 lays out version | chainType | refLen | ref | addrLen | addr for a 3-byte chain id', () => {
  // Sepolia = 11155111 = 0xaa36a7 (3 bytes). refLen = 0x03.
  const out = erc7930(ENS_CHAIN_ID, ERC8004_IDENTITY_REGISTRY_SEPOLIA);
  assert.equal(
    out,
    `0x0001000003aa36a714${ERC8004_IDENTITY_REGISTRY_SEPOLIA.slice(2).toLowerCase()}`,
  );
  // structural assertions
  assert.equal(out.slice(0, 6), '0x0001');        // version
  assert.equal(out.slice(6, 10), '0000');          // chainType (eip155)
  assert.equal(out.slice(10, 12), '03');           // chainRefLen = 3
  assert.equal(out.slice(12, 18), 'aa36a7');       // chainRef = 11155111
  assert.equal(out.slice(18, 20), '14');           // addrLen = 20
  assert.equal(out.length, 2 + (2 + 2 + 1 + 3 + 1 + 20) * 2); // 0x + 29 bytes
});

test('erc7930 strips leading zero bytes of the chain id (minimal reference)', () => {
  // chain id 1 -> one byte 0x01, not 0x0001
  assert.equal(erc7930(1, MAINNET_REGISTRY).slice(10, 14), '0101'); // refLen=01, ref=01
  // chain id 296 (Hedera testnet) = 0x0128 -> two bytes, refLen=02
  assert.equal(erc7930(296, MAINNET_REGISTRY).slice(10, 16), '020128');
});

test('erc7930 lowercases a checksummed address', () => {
  assert.ok(erc7930(1, MAINNET_REGISTRY).endsWith(MAINNET_REGISTRY.slice(2).toLowerCase()));
});

test('erc7930 rejects a non-20-byte address', () => {
  assert.throws(() => erc7930(1, '0x1234' as `0x${string}`), /20-byte/);
});

test('agentRegistrationKey composes the parameterized record key', () => {
  const reg = erc7930(ENS_CHAIN_ID, ERC8004_IDENTITY_REGISTRY_SEPOLIA);
  assert.equal(
    agentRegistrationKey(reg, 42),
    `agent-registration[${reg}][42]`,
  );
  // accepts bigint and string ids identically
  assert.equal(agentRegistrationKey(reg, 42n), agentRegistrationKey(reg, '42'));
});

test('agentRegistrationKey matches the ENSIP-25 worked mainnet example for agent 167', () => {
  assert.equal(
    agentRegistrationKey(MAINNET_VECTOR as `0x${string}`, 167),
    'agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]',
  );
});

test('agentRegistrationKey rejects ids containing bracket delimiters', () => {
  assert.throws(() => agentRegistrationKey(MAINNET_VECTOR as `0x${string}`, '1]['), /\[ or \]/);
});
