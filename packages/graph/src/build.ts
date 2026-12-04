import type { Address, Edge, Graph, IOURef } from './types.js';

export const edgeKey = (from: Address, to: Address): string => `${from}->${to}`;

export interface BuildOpts {
  roundEndSec: number;
  safetySec?: number; // default 75 (02 section 5); keep >= contract clearSafetySec
}

// Build the directed debt graph from open, non-senior IOUs. The caller filters by
// state, seniority and member default status (02 section 5); this only applies the
// clearability cutoff and aggregates pairs.
export function buildGraph(ious: IOURef[], nowSec: number, opts: BuildOpts): Graph {
  const safetySec = opts.safetySec ?? 75;
  const cutoff = Math.max(opts.roundEndSec + safetySec, nowSec);
  const edges = new Map<string, Edge>();
  const out = new Map<Address, Set<Address>>();
  const nodes = new Set<Address>();
  const dueOf = new Map<bigint, number>();

  for (const iou of ious) {
    if (iou.remaining <= 0n) continue;
    if (iou.dueAt <= cutoff) continue;
    dueOf.set(iou.id, iou.dueAt);
    const key = edgeKey(iou.debtor, iou.creditor);
    let edge = edges.get(key);
    if (!edge) {
      edge = { from: iou.debtor, to: iou.creditor, amount: 0n, iouIds: [] };
      edges.set(key, edge);
    }
    edge.amount += iou.remaining;
    edge.iouIds.push(iou.id);
    nodes.add(iou.debtor);
    nodes.add(iou.creditor);
    if (!out.has(iou.debtor)) out.set(iou.debtor, new Set());
    out.get(iou.debtor)!.add(iou.creditor);
  }

  for (const edge of edges.values()) {
    edge.iouIds.sort((a, b) => {
      const da = dueOf.get(a)!;
      const db = dueOf.get(b)!;
      if (da !== db) return da - db;
      return a < b ? -1 : a > b ? 1 : 0;
    });
  }

  return { nodes: [...nodes], edges, out };
}
