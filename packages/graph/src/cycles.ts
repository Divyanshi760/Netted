import type { Address, Graph } from './types.js';
import { edgeKey } from './build.js';

export interface Capacity {
  cap: Map<string, bigint>;
  out: Map<Address, Address[]>;
  nodes: Address[];
}

export function toCapacity(graph: Graph): Capacity {
  const cap = new Map<string, bigint>();
  const out = new Map<Address, Address[]>();
  for (const [key, edge] of graph.edges) {
    cap.set(key, edge.amount);
    if (!out.has(edge.from)) out.set(edge.from, []);
    out.get(edge.from)!.push(edge.to);
  }
  return { cap, out, nodes: [...graph.nodes] };
}

// A cycle is a node list [s, a, b, ...]; edges are consecutive pairs and the last
// node closes back to s.
export function minOnCycle(c: Capacity, cycle: Address[]): bigint {
  let m = -1n;
  for (let i = 0; i < cycle.length; i++) {
    const v = c.cap.get(edgeKey(cycle[i], cycle[(i + 1) % cycle.length]))!;
    if (m < 0n || v < m) m = v;
  }
  return m;
}

export function applyCycle(c: Capacity, cycle: Address[], m: bigint): void {
  for (let i = 0; i < cycle.length; i++) {
    const k = edgeKey(cycle[i], cycle[(i + 1) % cycle.length]);
    c.cap.set(k, c.cap.get(k)! - m);
  }
}

// greedy-long (02 section 6.2): the cycle maximizing m * length by DFS from each
// node, depth <= 8. Ties go to the cycle whose earliest-due IOU is earliest.
const DEPTH_LIMIT = 8;

export function bestCycleByScore(c: Capacity, dueMin: Map<string, number>): Address[] | null {
  let bestCycle: Address[] | null = null;
  let bestScore = -1n;
  let bestDue = Infinity;

  for (const start of c.nodes) {
    const path: Address[] = [start];
    const onPath = new Set<Address>([start]);

    const consider = (cycle: Address[]): void => {
      const m = minOnCycle(c, cycle);
      if (m <= 0n) return;
      const score = m * BigInt(cycle.length);
      let due = Infinity;
      for (let i = 0; i < cycle.length; i++) {
        const d = dueMin.get(edgeKey(cycle[i], cycle[(i + 1) % cycle.length])) ?? Infinity;
        if (d < due) due = d;
      }
      if (bestCycle === null || score > bestScore || (score === bestScore && due < bestDue)) {
        bestCycle = [...cycle];
        bestScore = score;
        bestDue = due;
      }
    };

    const dfs = (u: Address): void => {
      for (const v of c.out.get(u) ?? []) {
        if ((c.cap.get(edgeKey(u, v)) ?? 0n) <= 0n) continue;
        if (v === start) {
          if (path.length >= 2) consider(path);
          continue;
        }
        if (onPath.has(v) || path.length >= DEPTH_LIMIT) continue;
        path.push(v);
        onPath.add(v);
        dfs(v);
        path.pop();
        onPath.delete(v);
      }
    };

    dfs(start);
  }

  return bestCycle;
}

// greedy-short (02 section 6.1): the shortest positive-capacity cycle, found by BFS
// from each node and stopping at the first return.
export function shortestCycle(c: Capacity): Address[] | null {
  let best: Address[] | null = null;

  for (const start of c.nodes) {
    const parent = new Map<Address, Address>();
    const seen = new Set<Address>([start]);
    const queue: Address[] = [start];
    let found: Address[] | null = null;

    while (queue.length && !found) {
      const u = queue.shift()!;
      for (const v of c.out.get(u) ?? []) {
        if ((c.cap.get(edgeKey(u, v)) ?? 0n) <= 0n) continue;
        if (v === start) {
          const cycle = [u];
          let x = u;
          while (x !== start) {
            x = parent.get(x)!;
            cycle.push(x);
          }
          cycle.reverse(); // start ... u
          found = cycle;
          break;
        }
        if (!seen.has(v)) {
          seen.add(v);
          parent.set(v, u);
          queue.push(v);
        }
      }
    }

    if (found && (!best || found.length < best.length)) best = found;
  }

  return best;
}
