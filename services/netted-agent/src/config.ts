export const TICK_MS = 15_000;
export const BPS = 10_000n;
export const LUSD = 1_000_000n;
export const min = (a: bigint, b: bigint) => a < b ? a : b;
export const max = (a: bigint, b: bigint) => a > b ? a : b;

// ABI order of Netted.params(). Used by the chain and simulation snapshots.
export type SnapshotParams = readonly [number, number, number, number, bigint, bigint, bigint, number, bigint, number,
  bigint, bigint, number, bigint, number, bigint, number, bigint];

