import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nettedAbi } from '@netted/shared/abis/Netted';
import { encodeAbiParameters, encodeEventTopics, type Hex, type PublicClient } from 'viem';
import { contractReader, createIndexer, type MirrorLog, type Projection } from '../src/indexer.js';

const solver = '0x0000000000000000000000000000000000000001';
const transaction = `0x${'1'.repeat(64)}` as Hex;
const timestamp = '1796379000.250000000';
const topics = (eventName: 'ClearingProposed' | 'ClearingApplied') =>
  encodeEventTopics({ abi: nettedAbi, eventName, args: { roundId: 12n, solver } }) as MirrorLog['topics'];
const proposal: MirrorLog = {
  data: encodeAbiParameters([{ type: 'uint256' }, { type: 'bool' }], [3n, true]),
  topics: topics('ClearingProposed'), timestamp, transaction_hash: transaction, index: 0,
};
const applied: MirrorLog = {
  data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [3n, 3n, 0n]),
  topics: topics('ClearingApplied'), timestamp, transaction_hash: transaction, index: 1,
};

test('restart rebuilds rounds and the inclusive cursor delivers each same-timestamp log once', async () => {
  let logs = [proposal];
  const emitted: string[] = [];
  let projection: Projection = { members: [], ious: [] };
  const deps = {
    async *readLogs(since?: string) {
      if (since) assert.equal(since, timestamp);
      yield* logs;
    },
    readProjection: async () => projection,
    emit: ({ eventName }: { eventName: string }) => { emitted.push(eventName); },
  };
  const indexer = createIndexer(deps);
  await indexer.poll();
  assert.equal(indexer.state?.rounds[0]?.status, 'proposed');
  logs = [proposal, applied, applied];
  projection = { ...projection };
  await indexer.poll();
  await indexer.poll();
  assert.deepEqual(emitted, ['ClearingApplied']);
  const restarted = createIndexer(deps);
  await restarted.poll();
  assert.deepEqual(restarted.state, indexer.state);
});

test('a projection failure leaves the log available for retry', async () => {
  let fail = false;
  let logs = [proposal];
  const emitted: string[] = [];
  const indexer = createIndexer({
    async *readLogs() { yield* logs; },
    readProjection: async () => {
      if (fail) throw new Error('RPC unavailable');
      return { members: [], ious: [] };
    },
    emit: ({ eventName }) => emitted.push(eventName),
  });
  await indexer.poll();
  logs = [proposal, applied];
  fail = true;
  await assert.rejects(indexer.poll(), /RPC unavailable/);
  assert.equal(indexer.state?.rounds[0]?.status, 'proposed');
  fail = false;
  await indexer.poll();
  assert.deepEqual(emitted, ['ClearingApplied']);
});

test('contract projection pages IOUs at a single block', async () => {
  const pages: (readonly bigint[])[] = [];
  const client = {
    getBlockNumber: async () => 42n,
    async readContract({ functionName, blockNumber, args }: {
      functionName: string; blockNumber: bigint; args?: readonly bigint[];
    }) {
      assert.equal(blockNumber, 42n);
      if (functionName === 'getMembers') return [];
      if (functionName === 'iouCount') return 58n;
      assert.equal(functionName, 'getIOUs');
      assert.ok(args);
      pages.push(args);
      const [first, last] = args;
      return Array.from({ length: Number(last - first + 1n) }, (_, index) => ({ id: first + BigInt(index) }));
    },
  } as unknown as PublicClient;
  const state = await contractReader(client, solver)();
  assert.deepEqual(pages, [[1n, 20n], [21n, 40n], [41n, 58n]]);
  assert.deepEqual(state.ious.map(iou => iou.id), Array.from({ length: 58 }, (_, index) => BigInt(index + 1)));
});
