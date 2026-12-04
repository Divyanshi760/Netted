import type { Address } from '@netted/shared';

export type { Address };

export interface IOURef {
  id: bigint;
  debtor: Address;
  creditor: Address;
  remaining: bigint;
  createdAt: number;
  dueAt: number;
}

// Aggregated directed edge: from owes to, capacity = total remaining on the pair.
export interface Edge {
  from: Address;
  to: Address;
  amount: bigint;
  iouIds: bigint[]; // sorted by dueAt asc, then id
}

export interface Graph {
  nodes: Address[];
  edges: Map<string, Edge>; // key `${from}->${to}`
  out: Map<Address, Set<Address>>;
}

export interface Reduction {
  iouId: bigint;
  amount: bigint;
}

export interface ClearingResult {
  reductions: Reduction[]; // sorted by iouId ascending (the contract requires it)
  score: bigint;
  cycles: Address[][];
  strategy: string;
}

export type StrategyName = 'greedy-long' | 'greedy-short';
