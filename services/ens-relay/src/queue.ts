/**
 * Pure write queue. No I/O: `now()` is injected and writes are performed by the caller, which
 * reports the result via confirm/fail.
 *
 * - status changes flush immediately; numerics flush at most every `numericIntervalSec` per name,
 *   or sooner on a move beyond tolerance (10%);
 * - a newer value for the same name+key drops the stale queued one;
 * - one signer = one nonce, so writes drain one at a time, status-first then arrival order;
 * - `updatedAt` is never a trigger and never compared — it only rides along with a real change;
 * - failed writes are dropped, not retried (the reconcile catches up).
 *
 * In `status-only` mode (low balance) only status flushes; numerics wait.
 */
import { NUMERIC_KEYS, type MemberRecords, exceedsTolerance } from './sync.js';

export type GuardMode = 'normal' | 'status-only';

export interface QueuedWrite {
  name: string;
  records: Partial<MemberRecords>;
}

interface NameState {
  written?: MemberRecords;
  pending: Partial<MemberRecords>;
  numericReadyNow: boolean; // a pending numeric already exceeds tolerance
  lastNumericWriteAt: number;
  inFlight?: Partial<MemberRecords>;
  order: number; // first-offer sequence, for arrival-order ties
}

export interface WriteQueueOptions {
  numericIntervalSec: number;
  now: () => number; // unix seconds
  toleranceBps?: number;
}

const hasNumeric = (r: Partial<MemberRecords>) => NUMERIC_KEYS.some((k) => r[k] !== undefined);
const realChange = (r: Partial<MemberRecords>) => r.status !== undefined || hasNumeric(r);

export interface WriteQueue {
  offerEvent(name: string, next: MemberRecords): void;
  offerReconcile(name: string, next: MemberRecords): void;
  /** Names whose on-chain state must NOT be synced back (e.g. a pruned member still Active on-chain). */
  setPruned(names: Iterable<string>): void;
  seed(name: string, written: Partial<MemberRecords>): void;
  next(guard?: GuardMode): QueuedWrite | null;
  confirm(name: string): void;
  fail(name: string): void;
  state(): Record<string, { written?: Record<string, string>; pending: Record<string, string>; inFlight?: Record<string, string> }>;
}

export function createWriteQueue(opts: WriteQueueOptions): WriteQueue {
  const tolerance = opts.toleranceBps ?? 1000;
  const names = new Map<string, NameState>();
  const pruned = new Set<string>();
  let counter = 0;

  const get = (name: string): NameState => {
    let st = names.get(name);
    if (!st) {
      st = { pending: {}, numericReadyNow: false, lastNumericWriteAt: opts.now(), order: counter++ };
      names.set(name, st);
    }
    return st;
  };

  function recordChange(st: NameState, next: MemberRecords, keys: Partial<MemberRecords>, numericEarly: boolean) {
    if (!realChange(keys)) return;
    Object.assign(st.pending, keys);
    st.pending.updatedAt = next.updatedAt;
    if (numericEarly) st.numericReadyNow = true;
  }

  function setPruned(names: Iterable<string>): void {
    pruned.clear();
    for (const n of names) pruned.add(n);
  }

  function offerEvent(name: string, next: MemberRecords): void {
    if (pruned.has(name)) return; // pruned member: never sync its (still-Active) on-chain state back
    const st = get(name);
    const keys: Partial<MemberRecords> = {};
    let numericEarly = false;
    if (next.status !== st.written?.status) keys.status = next.status;
    for (const k of NUMERIC_KEYS) {
      if (st.written?.[k] !== next[k]) {
        keys[k] = next[k];
        if (exceedsTolerance(st.written?.[k] ?? 0n, next[k], tolerance)) numericEarly = true;
      }
    }
    recordChange(st, next, keys, numericEarly);
  }

  function offerReconcile(name: string, next: MemberRecords): void {
    if (pruned.has(name)) return; // pruned member: reconcile must not revert netted.status back to active
    const st = get(name);
    const keys: Partial<MemberRecords> = {};
    let numericChanged = false;
    if (next.status !== st.written?.status) keys.status = next.status;
    for (const k of NUMERIC_KEYS) {
      if (st.written?.[k] !== next[k] && exceedsTolerance(st.written?.[k] ?? 0n, next[k], tolerance)) {
        keys[k] = next[k];
        numericChanged = true;
      }
    }
    recordChange(st, next, keys, numericChanged);
  }

  function seed(name: string, written: Partial<MemberRecords>): void {
    const st = get(name);
    st.written = { status: 'none', creditLimit: 0n, outstanding: 0n, deposit: 0n, updatedAt: 0, ...written };
    st.lastNumericWriteAt = opts.now();
  }

  function ready(st: NameState, guard: GuardMode): boolean {
    if (st.inFlight) return false;
    if (st.pending.status !== undefined) return true;
    if (guard === 'status-only') return false;
    if (!hasNumeric(st.pending)) return false;
    return st.numericReadyNow || opts.now() - st.lastNumericWriteAt >= opts.numericIntervalSec;
  }

  function next(guard: GuardMode = 'normal'): QueuedWrite | null {
    const candidates = [...names.entries()].filter(([, st]) => ready(st, guard));
    if (candidates.length === 0) return null;
    candidates.sort(([, a], [, b]) => {
      const sa = a.pending.status !== undefined ? 0 : 1;
      const sb = b.pending.status !== undefined ? 0 : 1;
      return sa - sb || a.order - b.order;
    });
    const [name, st] = candidates[0];
    const batch: Partial<MemberRecords> = {};
    if (st.pending.status !== undefined) batch.status = st.pending.status;
    if (guard === 'normal') for (const k of NUMERIC_KEYS) if (st.pending[k] !== undefined) batch[k] = st.pending[k];
    batch.updatedAt = st.pending.updatedAt;
    st.inFlight = batch;
    return { name, records: batch };
  }

  function confirm(name: string): void {
    const st = names.get(name);
    if (!st?.inFlight) return;
    st.written = { ...(st.written ?? { status: 'none', creditLimit: 0n, outstanding: 0n, deposit: 0n, updatedAt: 0 }), ...st.inFlight } as MemberRecords;
    if (hasNumeric(st.inFlight)) st.lastNumericWriteAt = opts.now();
    for (const key of Object.keys(st.inFlight) as (keyof MemberRecords)[]) {
      if (st.pending[key] === st.inFlight[key]) delete st.pending[key];
    }
    st.inFlight = undefined;
    if (!hasNumeric(st.pending)) st.numericReadyNow = false;
  }

  function fail(name: string): void {
    const st = names.get(name);
    if (!st?.inFlight) return;
    for (const key of Object.keys(st.inFlight) as (keyof MemberRecords)[]) {
      if (st.pending[key] === st.inFlight[key]) delete st.pending[key];
    }
    st.inFlight = undefined;
    if (!hasNumeric(st.pending)) st.numericReadyNow = false;
  }

  function state() {
    const fmt = (r?: Partial<MemberRecords>) => {
      const out: Record<string, string> = {};
      if (!r) return out;
      for (const [k, v] of Object.entries(r)) out[k] = typeof v === 'bigint' ? v.toString() : String(v);
      return out;
    };
    const snapshot: Record<string, { written?: Record<string, string>; pending: Record<string, string>; inFlight?: Record<string, string> }> = {};
    for (const [name, st] of names) {
      snapshot[name] = { written: st.written ? fmt(st.written) : undefined, pending: fmt(st.pending), inFlight: st.inFlight ? fmt(st.inFlight) : undefined };
    }
    return snapshot;
  }

  return { offerEvent, offerReconcile, setPruned, seed, next, confirm, fail, state };
}
