import type { Address, ClearingResult, Graph, IOURef, Reduction, StrategyName } from './types.js';
import { edgeKey } from './build.js';
import { applyCycle, bestCycleByScore, minOnCycle, shortestCycle, toCapacity, type Capacity } from './cycles.js';
import { pairReductionsToIOUs } from './allocate.js';
import { MAX_REDUCTIONS } from './validate.js';

interface CancelledCycle {
  nodes: Address[];
  m: bigint;
}

type Picker = (c: Capacity, dueMin: Map<string, number>) => Address[] | null;

function dueMinMap(graph: Graph, ious: Map<bigint, IOURef>): Map<string, number> {
  const m = new Map<string, number>();
  for (const [key, edge] of graph.edges) {
    let d = Infinity;
    for (const id of edge.iouIds) {
      const due = ious.get(id)?.dueAt ?? Infinity;
      if (due < d) d = due;
    }
    m.set(key, d);
  }
  return m;
}

function cancel(graph: Graph, ious: Map<bigint, IOURef>, pick: Picker): CancelledCycle[] {
  const c = toCapacity(graph);
  const dueMin = dueMinMap(graph, ious);
  const cycles: CancelledCycle[] = [];
  for (;;) {
    const cycle = pick(c, dueMin);
    if (!cycle) break;
    const m = minOnCycle(c, cycle);
    if (m <= 0n) break;
    applyCycle(c, cycle, m);
    cycles.push({ nodes: cycle, m });
  }
  return cycles;
}

function accFrom(cycles: CancelledCycle[]): Map<string, bigint> {
  const acc = new Map<string, bigint>();
  for (const { nodes, m } of cycles) {
    for (let i = 0; i < nodes.length; i++) {
      const k = edgeKey(nodes[i], nodes[(i + 1) % nodes.length]);
      acc.set(k, (acc.get(k) ?? 0n) + m);
    }
  }
  return acc;
}

// Allocate to IOUs and, if that exceeds MAX_REDUCTIONS, drop the smallest cycles
// (by m * length) one at a time so conservation is preserved, then re-allocate.
function assemble(
  cycles: CancelledCycle[],
  graph: Graph,
  ious: Map<bigint, IOURef>,
  strategy: StrategyName,
): ClearingResult {
  let kept = cycles;
  let reductions = pairReductionsToIOUs(accFrom(kept), graph, ious);

  if (reductions.length > MAX_REDUCTIONS) {
    const ranked = [...cycles].sort(
      (a, b) => Number(b.m * BigInt(b.nodes.length) - a.m * BigInt(a.nodes.length)),
    );
    kept = [];
    for (const cyc of ranked) {
      const trial = [...kept, cyc];
      if (pairReductionsToIOUs(accFrom(trial), graph, ious).length <= MAX_REDUCTIONS) kept = trial;
    }
    reductions = pairReductionsToIOUs(accFrom(kept), graph, ious);
  }

  const score = reductions.reduce((s, r) => s + r.amount, 0n);
  return { reductions, score, cycles: kept.map((c) => c.nodes), strategy };
}

export function greedyLong(graph: Graph, ious: Map<bigint, IOURef>): ClearingResult {
  return assemble(cancel(graph, ious, bestCycleByScore), graph, ious, 'greedy-long');
}

export function greedyShort(graph: Graph, ious: Map<bigint, IOURef>): ClearingResult {
  return assemble(cancel(graph, ious, (c) => shortestCycle(c)), graph, ious, 'greedy-short');
}

export function runStrategy(
  strategy: StrategyName,
  graph: Graph,
  ious: Map<bigint, IOURef>,
): ClearingResult {
  return strategy === 'greedy-short' ? greedyShort(graph, ious) : greedyLong(graph, ious);
}

// The clearing most likely to win: the higher-scoring of the two greedy strategies
// (02 section 6.2). Used by the solver and the Netted agent.
export function bestClearing(graph: Graph, ious: Map<bigint, IOURef>): ClearingResult {
  const long = greedyLong(graph, ious);
  const short = greedyShort(graph, ious);
  return short.score > long.score ? short : long;
}

export type { Reduction };
