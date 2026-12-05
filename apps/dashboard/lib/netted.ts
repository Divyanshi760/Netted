/**
 * Netted contract event feed: read logs from the Hedera mirror node and decode them with the
 * canonical ABI (@netted/shared). Pure decode/summarize functions are unit-tested in netted.test.ts.
 */
import { decodeEventLog, type Hex } from 'viem';
import { nettedAbi } from '@netted/shared/abis/Netted';
import { config } from './config';
import { consensusToUnix, formatLusd, formatLcol, shortHex } from './format';

export interface MirrorLog {
  address: string;
  data: Hex;
  topics: Hex[];
  index: number;
  block_number: number;
  timestamp: string; // consensus timestamp
  transaction_hash: string; // 0x EVM hash
}

export interface NettedEvent {
  key: string; // stable de-dupe key
  eventName: string;
  args: Record<string, unknown>;
  txHash: string;
  at: number; // unix seconds
  logIndex: number;
  blockNumber: number;
}

/** The subset we surface in the feed, newest-first, as plain language. */
const FEED_EVENTS = new Set([
  'IOUIssued', 'IOUReduced', 'IOUSettled', 'IOUCancelled', 'IOUWrittenOff',
  'ClearingProposed', 'ClearingApplied', 'ClearingVoided',
  'DefaultDeclared', 'BridgeLoanIssued', 'SwapExecuted', 'RecoveryDistributed',
  'CreditLimitSet', 'StatusChanged', 'SolverRewardsClaimed', 'MemberJoined', 'MemberExited',
]);

/** Decode one mirror-node log. Returns null for logs that don't match the Netted ABI. */
export function decodeNettedLog(log: MirrorLog): NettedEvent | null {
  try {
    const decoded = decodeEventLog({
      abi: nettedAbi,
      data: log.data,
      topics: log.topics as [Hex, ...Hex[]],
      strict: false,
    });
    return {
      key: `${log.transaction_hash}:${log.index}`,
      eventName: decoded.eventName,
      args: (decoded.args ?? {}) as Record<string, unknown>,
      txHash: log.transaction_hash,
      at: consensusToUnix(log.timestamp),
      logIndex: log.index,
      blockNumber: log.block_number,
    };
  } catch {
    return null;
  }
}

export function decodeLogs(logs: MirrorLog[]): NettedEvent[] {
  return logs
    .map(decodeNettedLog)
    .filter((e): e is NettedEvent => e !== null && FEED_EVENTS.has(e.eventName));
}

export type Labeler = (address: unknown) => string;

const plainLabeler: Labeler = (a) => shortHex(a as string);

/** Plain-language one-liner per event, with amounts in token units. */
export function summarize(ev: NettedEvent, label: Labeler = plainLabeler): {
  tag: string;
  tone: 'neutral' | 'accent' | 'warn' | 'danger';
  title: string;
  detail: string;
} {
  const a = ev.args;
  const lusd = (v: unknown) => `${formatLusd(v as bigint)} LUSD`;
  const lcol = (v: unknown) => `${formatLcol(v as bigint)} LCOL`;
  switch (ev.eventName) {
    case 'IOUIssued':
      return { tag: 'IOU', tone: 'neutral', title: 'IOU issued',
        detail: `${label(a.debtor)} owes ${label(a.creditor)} ${lusd(a.amount)} · #${a.id}` };
    case 'IOUReduced':
      return { tag: 'Clearing', tone: 'accent', title: 'IOU reduced by clearing',
        detail: `#${a.id} −${lusd(a.amount)} · ${lusd(a.remaining)} left` };
    case 'IOUSettled':
      return { tag: 'Settle', tone: 'neutral', title: 'IOU settled in cash',
        detail: `#${a.id} ${lusd(a.amount)} · ${lusd(a.remaining)} left` };
    case 'IOUCancelled':
      return { tag: 'IOU', tone: 'neutral', title: 'IOU cancelled', detail: `#${a.id}` };
    case 'IOUWrittenOff':
      return { tag: 'IOU', tone: 'warn', title: 'IOU written off', detail: `#${a.id}` };
    case 'ClearingProposed':
      return { tag: 'Clearing', tone: 'neutral', title: 'Clearing proposed',
        detail: `round ${a.roundId} · ${label(a.solver)} · ${lusd(a.score)}${a.isBest ? ' · best' : ''}` };
    case 'ClearingApplied': {
      const reward = (a.reward as bigint) > 0n ? ` · earned ${lusd(a.reward)}` : '';
      return { tag: 'Clearing', tone: 'accent', title: 'Debt cancelled by loop',
        detail: `round ${a.roundId} · ${lusd(a.score)} cancelled by ${label(a.solver)} · ${a.count} IOUs${reward}` };
    }
    case 'ClearingVoided':
      return { tag: 'Clearing', tone: 'warn', title: 'Clearing voided', detail: `round ${a.roundId}` };
    case 'DefaultDeclared':
      return { tag: 'Default', tone: 'danger', title: 'Default declared',
        detail: `${label(a.member)} · IOU #${a.iouId} · seized ${lcol(a.seized)}` };
    case 'BridgeLoanIssued':
      return { tag: 'Bridge', tone: 'neutral', title: 'Bridge loan issued',
        detail: `${label(a.member)} · ${lusd(a.principal)} · IOU #${a.iouId}` };
    case 'SwapExecuted':
      return { tag: 'Swap', tone: 'warn', title: 'Collateral swapped',
        detail: `${label(a.member)} · ${lcol(a.lcolIn)} → ${lusd(a.lusdOut)}` };
    case 'RecoveryDistributed':
      return { tag: 'Recovery', tone: 'accent', title: 'Recovery distributed',
        detail: `${label(a.member)} · ${lusd(a.toCreditors)} to creditors · ${lusd(a.shortfall)} short` };
    case 'CreditLimitSet':
      return { tag: 'Credit', tone: 'neutral', title: 'Credit limit set',
        detail: `${label(a.member)} · ${lusd(a.oldLimit)} → ${lusd(a.newLimit)}` };
    case 'StatusChanged':
      return { tag: 'Status', tone: 'warn', title: 'Status changed', detail: `${label(a.member)}` };
    case 'SolverRewardsClaimed':
      return { tag: 'Reward', tone: 'accent', title: 'Solver rewards claimed',
        detail: `${label(a.solver)} · ${lusd(a.amount)}` };
    case 'MemberJoined':
      return { tag: 'Member', tone: 'neutral', title: 'Member joined', detail: `${label(a.member)}` };
    case 'MemberExited':
      return { tag: 'Member', tone: 'warn', title: 'Member exited', detail: `${label(a.member)}` };
    default:
      return { tag: 'Event', tone: 'neutral', title: ev.eventName, detail: '' };
  }
}

/** Fetch recent contract logs from the mirror node (newest first). CORS: * (verified). */
export async function fetchContractLogs(limit = 60): Promise<MirrorLog[]> {
  const url = `${config.hederaMirrorUrl}/api/v1/contracts/${config.nettedContractEvm}/results/logs?order=desc&limit=${limit}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`mirror node ${res.status}`);
  const data = (await res.json()) as { logs: MirrorLog[] };
  return data.logs ?? [];
}

/**
 * Fetch a deeper slice of logs by following the mirror node's pagination. The graph needs enough
 * history to reconstruct every still-open IOU, not just the latest page. Capped by maxPages.
 */
export async function fetchContractLogsPaged(maxPages = 6, perPage = 100): Promise<MirrorLog[]> {
  let path: string | null =
    `/api/v1/contracts/${config.nettedContractEvm}/results/logs?order=desc&limit=${perPage}`;
  const out: MirrorLog[] = [];
  for (let i = 0; i < maxPages && path; i++) {
    const res = await fetch(`${config.hederaMirrorUrl}${path}`, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`Hedera Mirror Node returned HTTP ${res.status}.`);
    const data = (await res.json()) as { logs: MirrorLog[]; links?: { next?: string | null } };
    out.push(...(data.logs ?? []));
    path = data.links?.next ?? null;
  }
  if (path) throw new Error('Hedera history exceeded the dashboard read limit.');
  return [...new Map(out.map(log => [`${log.transaction_hash}:${log.index}`, log])).values()];
}
