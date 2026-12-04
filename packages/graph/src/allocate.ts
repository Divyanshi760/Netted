import type { Graph, IOURef, Reduction } from './types.js';

// Map per-pair reductions back to individual IOUs (02 section 6.5): walk each edge's
// iouIds earliest-due first, taking min(remaining, left) until the reduction is used up.
export function pairReductionsToIOUs(
  edgeReductions: Map<string, bigint>,
  graph: Graph,
  ious: Map<bigint, IOURef>,
): Reduction[] {
  const byId = new Map<bigint, bigint>();

  for (const [key, total] of edgeReductions) {
    if (total <= 0n) continue;
    const edge = graph.edges.get(key);
    if (!edge) continue;
    let left = total;
    for (const id of edge.iouIds) {
      if (left <= 0n) break;
      const iou = ious.get(id);
      if (!iou || iou.remaining <= 0n) continue;
      const take = iou.remaining < left ? iou.remaining : left;
      byId.set(id, (byId.get(id) ?? 0n) + take);
      left -= take;
    }
  }

  return [...byId.entries()]
    .map(([iouId, amount]) => ({ iouId, amount }))
    .sort((a, b) => (a.iouId < b.iouId ? -1 : a.iouId > b.iouId ? 1 : 0));
}
