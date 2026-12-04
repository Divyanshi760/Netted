import { setTimeout as sleep } from 'node:timers/promises';
import { nettedAbi } from '@netted/shared/abis/Netted';
import { AbiEventSignatureNotFoundError, decodeEventLog, type Address, type Hex, type PublicClient } from 'viem';

const eventNames = {
  MemberJoined: 'member.joined', DepositChanged: 'member.deposit', IOUIssued: 'iou.issued',
  IOUSettled: 'iou.settled', IOUReduced: 'iou.reduced', IOUCancelled: 'iou.cancelled',
  IOUWrittenOff: 'iou.written_off', ClearingProposed: 'clearing.proposed.onchain',
  ClearingApplied: 'clearing.applied', ClearingVoided: 'clearing.voided', CreditLimitSet: 'credit.limit',
  StatusChanged: 'status.changed', BridgeLoanIssued: 'bridge.issued', SwapExecuted: 'swap.executed',
  DefaultDeclared: 'default.declared', RecoveryDistributed: 'recovery.distributed',
  RewardPoolFunded: 'reward_pool.funded', SolverRewardsClaimed: 'solver.rewards_claimed',
  MemberExited: 'member.exited', ParamsUpdated: 'params.updated',
} as const;

export interface MirrorLog {
  block_number?: number;
  data: Hex;
  topics: [Hex, ...Hex[]];
  timestamp: string;
  transaction_hash: Hex;
  index: number;
}

type Decoded = ReturnType<typeof decodeNettedLog>;
type IndexedEvent = NonNullable<Decoded>;
type RoundHistory = { id: bigint; score: bigint; solver?: Address; status: 'proposed' | 'applied' | 'voided'; txHash: Hex };
type DefaultHistory = IndexedEvent & { eventName: 'DefaultDeclared' | 'RecoveryDistributed' };

function decodeNettedLog(log: MirrorLog) {
  try {
    const decoded = decodeEventLog({ abi: nettedAbi, data: log.data, topics: log.topics });
    const { eventName } = decoded;
    const type = eventNames[eventName as keyof typeof eventNames] ?? `contract.${eventName}`;
    return { ...decoded, type, id: logId(log), timestamp: log.timestamp, txHash: log.transaction_hash };
  } catch (error) {
    if (!(error instanceof AbiEventSignatureNotFoundError)) throw error;
    return null;
  }
}

const logId = (log: MirrorLog) => `${log.transaction_hash}:${log.index}`;
const timestampKey = (timestamp: string) => {
  const [seconds, fraction = ''] = timestamp.split('.');
  return BigInt(seconds) * 1_000_000_000n + BigInt(fraction.padEnd(9, '0'));
};

export function mirrorLogs(mirror: string, contract: Address) {
  const endpoint = new URL(`/api/v1/contracts/${contract}/results/logs`, mirror);
  endpoint.searchParams.set('order', 'asc');
  endpoint.searchParams.set('limit', '100');
  return async function* (timestamp?: string) {
    const initial = new URL(endpoint);
    if (timestamp) initial.searchParams.set('timestamp', `gte:${timestamp}`);
    let page: URL | null = initial;
    while (page) {
      const response = await fetch(page, { signal: AbortSignal.timeout(8_000) });
      if (!response.ok) throw new Error(`Mirror log query returned HTTP ${response.status}`);
      const body = await response.json() as { logs: MirrorLog[]; links: { next: string | null } };
      yield* body.logs;
      page = body.links.next ? new URL(body.links.next, endpoint) : null;
      if (page && page.origin !== endpoint.origin) throw new Error('Unexpected Mirror Node pagination origin');
    }
  };
}

export function contractReader(client: PublicClient, contract: Address) {
  const read = { address: contract, abi: nettedAbi } as const;
  async function readIOUs(iouCount: bigint, blockNumber: bigint) {
    const ious = [];
    for (let from = 1n; from <= iouCount; from += 20n) {
      const to = from + 19n < iouCount ? from + 19n : iouCount;
      ious.push(...await client.readContract({ ...read, blockNumber, functionName: 'getIOUs', args: [from, to] }));
    }
    return ious;
  }

  return async (minimumBlock?: bigint) => {
    const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
    if (minimumBlock !== undefined && blockNumber < minimumBlock) throw new Error('RPC is behind the latest indexed log');
    const [addresses, iouCount] = await Promise.all([
      client.readContract({ ...read, blockNumber, functionName: 'getMembers' }),
      client.readContract({ ...read, blockNumber, functionName: 'iouCount' }),
    ]);
    const [members, ious] = await Promise.all([
      Promise.all(addresses.map(async (address) => ({
        address, ...await client.readContract({ ...read, blockNumber, functionName: 'getMember', args: [address] }),
      }))),
      readIOUs(iouCount, blockNumber),
    ]);
    return { members, ious };
  };
}

export type Projection = Awaited<ReturnType<ReturnType<typeof contractReader>>>;

export function createIndexer(options: {
  readLogs: (since?: string) => AsyncIterable<MirrorLog>;
  readProjection: (minimumBlock?: bigint) => Promise<Projection>;
  emit: (event: IndexedEvent) => void;
}) {
  let cursor: string | undefined;
  let seenAtCursor = new Set<string>();
  let snapshot: (Projection & { indexedThrough?: string; rounds: RoundHistory[]; defaults: DefaultHistory[]; defaultedVolume: Map<string, bigint> }) | undefined;
  let rounds = new Map<bigint, RoundHistory>();
  let defaults: DefaultHistory[] = [];
  let openAmounts = new Map<bigint, { debtor: string; remaining: bigint }>();
  let defaultedVolume = new Map<string, bigint>();
  let lastPoll: number | undefined;
  const emittedSinceSnapshot = new Set<string>();
  let updating = false;

  async function poll() {
    let nextCursor = cursor;
    let minimumBlock: bigint | undefined;
    let nextSeen = new Set(seenAtCursor);
    const events: IndexedEvent[] = [];
    for await (const log of options.readLogs(cursor)) {
      const ts = timestampKey(log.timestamp);
      if (nextCursor && ts < timestampKey(nextCursor)) throw new Error('Mirror logs were out of order');
      if (!nextCursor || ts > timestampKey(nextCursor)) {
        nextCursor = log.timestamp;
        nextSeen = new Set();
      }
      const id = logId(log);
      if (nextSeen.has(id)) continue;
      nextSeen.add(id);
      const event = decodeNettedLog(log);
      if (event) {
        events.push(event);
        if (log.block_number !== undefined) minimumBlock = BigInt(log.block_number);
        if (snapshot && !emittedSinceSnapshot.has(id)) {
          updating = true;
          options.emit(event);
          emittedSinceSnapshot.add(id);
        }
      }
    }

    if (!snapshot || events.length) {
      const state = await options.readProjection(minimumBlock);
      const nextRounds = new Map(rounds);
      const nextDefaults = [...defaults];
      const nextOpen = new Map(openAmounts);
      const nextVolume = new Map(defaultedVolume);
      const projectedById = new Map(state.ious.map(iou => [iou.id, iou]));
      for (const event of events) {
        const { eventName, args, txHash } = event;
        if (eventName === 'IOUIssued') {
          nextOpen.set(args.id, { debtor: args.debtor.toLowerCase(), remaining: args.amount });
        } else if (eventName === 'BridgeLoanIssued') {
          const iou = projectedById.get(args.iouId);
          if (iou) nextOpen.set(args.iouId, { debtor: args.member.toLowerCase(), remaining: iou.original });
        } else if (eventName === 'IOUSettled' || eventName === 'IOUReduced') {
          const iou = nextOpen.get(args.id);
          if (!args.remaining) nextOpen.delete(args.id);
          else if (iou) nextOpen.set(args.id, { ...iou, remaining: args.remaining });
        } else if (eventName === 'IOUCancelled') {
          nextOpen.delete(args.id);
        } else if (eventName === 'DefaultDeclared') {
          const debtor = args.member.toLowerCase();
          let amount = nextVolume.get(debtor) ?? 0n;
          for (const [id, iou] of nextOpen) {
            if (iou.debtor !== debtor) continue;
            amount += iou.remaining;
            nextOpen.delete(id);
          }
          nextVolume.set(debtor, amount);
        }
        if ((eventName === 'ClearingProposed' && args.isBest) || eventName === 'ClearingApplied') {
          nextRounds.set(args.roundId, {
            id: args.roundId, score: args.score, solver: args.solver, txHash,
            status: eventName === 'ClearingApplied' ? 'applied' : 'proposed',
          });
        } else if (eventName === 'ClearingVoided') {
          const prior = nextRounds.get(args.roundId);
          nextRounds.set(args.roundId, { ...prior, id: args.roundId, score: prior?.score ?? 0n, txHash, status: 'voided' });
        } else if (eventName === 'DefaultDeclared' || eventName === 'RecoveryDistributed') {
          nextDefaults.push(event as DefaultHistory);
        }
      }
      rounds = nextRounds;
      defaults = nextDefaults;
      openAmounts = nextOpen;
      defaultedVolume = nextVolume;
      snapshot = { ...state, indexedThrough: nextCursor, rounds: [...rounds.values()], defaults, defaultedVolume };
      emittedSinceSnapshot.clear();
      updating = false;
    }
    cursor = nextCursor;
    seenAtCursor = nextSeen;
    lastPoll = Date.now();
  }

  async function run() {
    for (;;) {
      const started = Date.now();
      try {
        await poll();
      } catch (error) {
        console.error(error instanceof Error && 'shortMessage' in error ? error.shortMessage : error);
      }
      await sleep(Math.max(0, 2_000 - (Date.now() - started)));
    }
  }

  return { poll, run, get state() { return snapshot; }, get lastPoll() { return lastPoll; }, get updating() { return updating; } };
}
