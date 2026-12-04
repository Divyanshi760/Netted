import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Thrown when a read (or other idempotent call) keeps failing after every retry.
 * Callers use it to distinguish "I could not find out" from "it definitely failed":
 * an unknown outcome must never be treated as a confirmed failure.
 */
export class RpcUnavailableError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'RpcUnavailableError';
  }
}

export interface RetryOptions {
  tries?: number;
  baseMs?: number;
  maxMs?: number;
  label?: string;
  signal?: AbortSignal;
}

/**
 * Bounded retry with exponential backoff and jitter. Defaults to ~4 attempts from
 * 250 ms up to 2 s. Use ONLY for reads and idempotent calls — never a transaction
 * submission, which could double-send. On exhaustion it throws RpcUnavailableError.
 */
export async function retry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const { tries = 4, baseMs = 250, maxMs = 2_000, label = 'rpc', signal } = opts;
  let last: unknown;
  for (let attempt = 0; attempt < tries; attempt++) {
    signal?.throwIfAborted();
    try {
      return await fn();
    } catch (error) {
      if (signal?.aborted) throw error;
      last = error;
      if (attempt === tries - 1) break;
      const ceiling = Math.min(maxMs, baseMs * 2 ** attempt);
      const delay = ceiling / 2 + Math.random() * (ceiling / 2); // jitter within [ceiling/2, ceiling]
      await sleep(delay, undefined, { signal });
    }
  }
  const reason = last instanceof Error && 'shortMessage' in last ? (last as { shortMessage: string }).shortMessage : last;
  throw new RpcUnavailableError(`${label} unavailable after ${tries} attempts: ${reason}`, last);
}

/**
 * Wraps a viem public client so its read actions (readContract, getBlock, getBlockNumber,
 * multicall) retry transient failures. Writes go through a separate wallet client and are
 * intentionally left untouched. One shared implementation for every service.
 */
export function withRpcRetry<T extends {
  readContract: (...args: never[]) => Promise<unknown>;
  getBlock: (...args: never[]) => Promise<unknown>;
  getBlockNumber: (...args: never[]) => Promise<unknown>;
  multicall?: (...args: never[]) => Promise<unknown>;
  extend: (fn: (client: unknown) => Record<string, unknown>) => T;
}>(client: T, opts: RetryOptions = {}): T {
  const readContract = client.readContract.bind(client);
  const getBlock = client.getBlock.bind(client);
  const getBlockNumber = client.getBlockNumber.bind(client);
  const multicall = client.multicall?.bind(client);
  const wrap = (label: string, fn: (...args: never[]) => Promise<unknown>) =>
    (...args: never[]) => retry(() => fn(...args), { ...opts, label });
  return client.extend(() => ({
    readContract: wrap('readContract', readContract),
    getBlock: wrap('getBlock', getBlock),
    getBlockNumber: wrap('getBlockNumber', getBlockNumber),
    ...(multicall ? { multicall: wrap('multicall', multicall) } : {}),
  })) as T;
}
