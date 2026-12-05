import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keccak256, toBytes, recoverTypedDataAddress, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  CONSENT_TYPEHASH, CONSENT_TYPES, consentTypedData, hashConsent,
  accountsListKey, accountProofKey,
  encodeAccountsList, decodeAccountsList, encodeAccountProof, decodeAccountProof,
  diffDataRecords, type Consent,
} from '../src/ensip28.js';
import { ENS_CHAIN_ID, COIN_TYPE } from '../src/ens.js';

const HEDERA = BigInt(296); // accountChainId for Hedera EVM accounts
const A = '0x1E8224183937621356022d066A628114eFF0d28F' as const;
const B = '0x0c36F7e981b298E3744727A5C00fEA37EB598436' as const;

test('CONSENT_TYPEHASH equals keccak256 of the exact EIP-712 type string', () => {
  const typeString = 'Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)';
  assert.equal(keccak256(toBytes(typeString)), CONSENT_TYPEHASH);
});

test('consent typed-data round-trips through sign + recover (hashing is self-consistent)', async () => {
  // A throwaway key standing in for a Hedera EVM (secp256k1) account.
  const signer = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
  const consent: Consent = {
    node: keccak256(toBytes('writer.netted.eth')),
    accountChainId: HEDERA,
    account: signer.address,
    expiresAt: 1800000000n,
  };
  const typed = consentTypedData(consent, ENS_CHAIN_ID);
  const signature = await signer.signTypedData(typed);
  const recovered = await recoverTypedDataAddress({ ...typed, signature });
  assert.equal(getAddress(recovered), getAddress(signer.address));
});

test('consent hash is domain-separated by the records chain id', () => {
  const consent: Consent = { node: keccak256(toBytes('x.eth')), accountChainId: HEDERA, account: A, expiresAt: 1n };
  assert.notEqual(hashConsent(consent, ENS_CHAIN_ID), hashConsent(consent, 1));
});

test('CONSENT_TYPES lists fields in the ENSIP-28 order', () => {
  assert.deepEqual(CONSENT_TYPES.Consent.map((f) => f.name), ['node', 'accountChainId', 'account', 'expiresAt']);
});

test('record keys use decimal chain id and lowercase account', () => {
  assert.equal(accountsListKey(HEDERA), 'accounts[296]');
  assert.equal(accountProofKey(HEDERA, A), `accounts[296][${A.toLowerCase()}]`);
  // Hedera EVM coin type is unrelated to the ENSIP-28 chain id (sanity: keep them distinct).
  assert.notEqual(String(HEDERA), String(COIN_TYPE.hederaEvm));
});

test('accounts list encodes as consecutive 32-byte words (no dynamic-array header) and round-trips', () => {
  const enc = encodeAccountsList([A, B]);
  // Two addresses => exactly 2 words, each left-padded with 12 zero bytes.
  assert.equal((enc.length - 2) / 64, 2);
  assert.equal(enc.slice(2, 26), '0'.repeat(24));                 // 12 zero bytes of word 0
  assert.equal(enc.slice(26, 66).toLowerCase(), A.slice(2).toLowerCase());
  assert.deepEqual(
    decodeAccountsList(enc).map((a) => a.toLowerCase()),
    [A.toLowerCase(), B.toLowerCase()],
  );
});

test('empty accounts list encodes/decodes as nothing', () => {
  assert.equal(encodeAccountsList([]), '0x');
  assert.deepEqual(decodeAccountsList('0x'), []);
  assert.deepEqual(decodeAccountsList(null), []);
});

test('account proof encodes abi.encode(uint256 expiresAt, bytes signature) and round-trips', () => {
  const sig = ('0x' + 'ab'.repeat(65)) as `0x${string}`;
  const enc = encodeAccountProof(1800000000n, sig);
  const dec = decodeAccountProof(enc);
  assert.equal(dec.expiresAt, 1800000000n);
  assert.equal(dec.signature, sig);
});

test('diffDataRecords returns only changed/new records', () => {
  const current = {
    'accounts[296]': encodeAccountsList([A]),
    'accounts[296][x]': '0xdead' as `0x${string}`,
  };
  const desired = [
    { key: 'accounts[296]', value: encodeAccountsList([A]) },        // unchanged -> dropped
    { key: 'accounts[296][x]', value: '0xbeef' as `0x${string}` },   // changed  -> kept
    { key: 'accounts[296][y]', value: '0xcafe' as `0x${string}` },   // new      -> kept
  ];
  assert.deepEqual(
    diffDataRecords(current, desired).map((d) => d.key),
    ['accounts[296][x]', 'accounts[296][y]'],
  );
});

test('diffDataRecords is case-insensitive on hex', () => {
  const current = { k: '0xABCD' as `0x${string}` };
  assert.deepEqual(diffDataRecords(current, [{ key: 'k', value: '0xabcd' as `0x${string}` }]), []);
});
