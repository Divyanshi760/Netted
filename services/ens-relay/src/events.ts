/**
 * Indexer events are triggers only: the value written to ENS always comes from a pinned `getMember`
 * read, never the event payload.
 */
import { getAddress, type Address } from 'viem';
import { memberToRecords, type Member } from './sync.js';
import type { WriteQueue } from './queue.js';

/** Events that change one member's dynamic records and carry its address. Events without a member
 *  address (e.g. clearing.applied) are left to the reconcile sweep. */
export const MEMBER_EVENTS = new Set<string>([
  'member.joined', 'member.deposit', 'credit.limit', 'status.changed',
  'default.declared', 'recovery.distributed', 'bridge.issued', 'member.exited',
  'iou.issued', 'iou.settled', 'iou.reduced', 'iou.cancelled', 'iou.written_off', 'swap.executed',
]);

export interface EventPayload {
  [field: string]: unknown;
  consensusTimestamp?: string; // Hedera "seconds.nanos"
}

export function memberAddressOf(payload: EventPayload): Address | null {
  const raw = payload.member ?? payload.debtor ?? payload.account ?? payload.from;
  if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(raw)) return null;
  return getAddress(raw);
}

export function eventTimeSec(payload: EventPayload, envelopeTsMs?: number): number {
  const ts = payload.consensusTimestamp;
  if (typeof ts === 'string' && /^\d+(\.\d+)?$/.test(ts)) return Number(ts.split('.')[0]);
  return Math.floor((envelopeTsMs ?? Date.now()) / 1000);
}

export interface EventDeps {
  labelOf: (address: Address) => string | null;
  nameOf: (label: string) => string;
  getMember: (address: Address) => Promise<Member>;
  queue: WriteQueue;
  log?: (message: string) => void;
}

export async function onMemberEvent(type: string, payload: EventPayload, deps: EventDeps): Promise<void> {
  if (!MEMBER_EVENTS.has(type)) return;
  const address = memberAddressOf(payload);
  if (!address) return;
  const label = deps.labelOf(address);
  if (!label) {
    deps.log?.(`ignored ${type} for unmapped address ${address}`);
    return;
  }
  const member = await deps.getMember(address);
  deps.queue.offerEvent(deps.nameOf(label), memberToRecords(member, eventTimeSec(payload)));
}
