import type { Address } from '@netted/shared';

export interface IOURef {
  id: bigint;
  debtor: Address;
  creditor: Address;
  remaining: bigint;
  createdAt: number;
  dueAt: number;
}

export interface Edge {
  from: Address;
  to: Address;
  amount: bigint;
  iouIds: bigint[];
}

export interface Graph {
  nodes: Address[];
  edges: Map<string, Edge>;
  out: Map<Address, Set<Address>>;
}

export interface Reduction {
  iouId: bigint;
  amount: bigint;
}

export interface ClearingResult {
  reductions: Reduction[];
  score: bigint;
  cycles: Address[][];
  strategy: string;
}
