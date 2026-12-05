import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeEventTopics, encodeAbiParameters, type Hex } from 'viem';
import { nettedAbi } from '@netted/shared/abis/Netted';
import { decodeNettedLog, decodeLogs, summarize, type MirrorLog, type NettedEvent } from './netted.ts';

const A1 = '0x1111111111111111111111111111111111111111';
const A2 = '0x2222222222222222222222222222222222222222';

function makeLog(eventName: string, indexedArgs: Record<string, unknown>, data: Hex, index = 0): MirrorLog {
  const topics = encodeEventTopics({ abi: nettedAbi, eventName, args: indexedArgs } as never) as Hex[];
  return {
    address: '0x531b0Cbfa16B1509a267dEAFfB5A20ad9B04dEF0',
    data, topics, index, block_number: 1,
    timestamp: '1796421696.0', transaction_hash: `0xtx${index}`,
  };
}

test('decodeNettedLog decodes a real IOUIssued log round-trip', () => {
  const data = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'uint64' }, { type: 'bytes32' }],
    [10_000_000n, 1796421999n, `0x${'00'.repeat(32)}`],
  );
  const ev = decodeNettedLog(makeLog('IOUIssued', { id: 5n, debtor: A1, creditor: A2 }, data))!;
  assert.equal(ev.eventName, 'IOUIssued');
  assert.equal(ev.args.id, 5n);
  assert.equal((ev.args.debtor as string).toLowerCase(), A1);
  assert.equal(ev.args.amount, 10_000_000n);
});

test('decodeNettedLog decodes ClearingApplied', () => {
  const data = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
    [22_000_000n, 3n, 100_000n],
  );
  const ev = decodeNettedLog(makeLog('ClearingApplied', { roundId: 128n, solver: A1 }, data))!;
  assert.equal(ev.eventName, 'ClearingApplied');
  assert.equal(ev.args.score, 22_000_000n);
  assert.equal(ev.args.reward, 100_000n);
});

test('decodeNettedLog returns null for a non-matching log', () => {
  assert.equal(decodeNettedLog({ ...makeLog('IOUIssued', { id: 1n, debtor: A1, creditor: A2 }, '0x'), topics: ['0xdeadbeef'] as Hex[] }), null);
});

test('decodeLogs keeps only feed events', () => {
  const data = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [1n, 1n, 0n]);
  const logs = [makeLog('ClearingApplied', { roundId: 1n, solver: A1 }, data)];
  assert.equal(decodeLogs(logs).length, 1);
});

test('summarize produces plain language with a labeler', () => {
  const ev: NettedEvent = {
    key: 'k', eventName: 'ClearingApplied', at: 1, logIndex: 0, blockNumber: 1, txHash: '0x',
    args: { roundId: 128n, solver: A1, score: 22_000_000n, count: 3n, reward: 100_000n },
  };
  const s = summarize(ev, () => 'solver-a');
  assert.equal(s.title, 'Debt cancelled by loop');
  assert.match(s.detail, /22\.00 LUSD cancelled by solver-a/);
  assert.match(s.detail, /earned 0\.10 LUSD/);
});

test('summarize omits "earned" when reward is zero', () => {
  const ev: NettedEvent = {
    key: 'k', eventName: 'ClearingApplied', at: 1, logIndex: 0, blockNumber: 1, txHash: '0x',
    args: { roundId: 1n, solver: A1, score: 1_000_000n, count: 1n, reward: 0n },
  };
  assert.doesNotMatch(summarize(ev).detail, /earned/);
});
