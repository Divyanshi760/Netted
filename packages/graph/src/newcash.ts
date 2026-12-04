import type { Address, Graph } from './types.js';

export function newCashNeeded(graph: Graph, buyer: Address, seller: Address, amount: bigint) {
  if (buyer === seller || amount <= 0n) return { clearable: 0n, newCash: amount, path: undefined };
  const residual = new Map<Address, Map<Address, bigint>>();
  const set = (from: Address, to: Address, capacity: bigint) => {
    let neighbors = residual.get(from);
    if (!neighbors) residual.set(from, neighbors = new Map());
    neighbors.set(to, capacity);
  };
  const get = (from: Address, to: Address) => residual.get(from)?.get(to) ?? 0n;
  for (const { from, to, amount: capacity } of graph.edges.values()) {
    set(from, to, capacity);
    set(to, from, get(to, from));
  }

  let clearable = 0n;
  let path: Address[] | undefined;
  while (clearable < amount) {
    const queue = [seller];
    const parent = new Map<Address, Address>([[seller, seller]]);
    for (let i = 0; i < queue.length && !parent.has(buyer); i++) {
      for (const [next, capacity] of residual.get(queue[i]) ?? []) {
        if (capacity <= 0n || parent.has(next)) continue;
        parent.set(next, queue[i]);
        queue.push(next);
      }
    }
    if (!parent.has(buyer)) break;
    const route = [buyer];
    let flow = amount - clearable;
    for (let to = buyer; to !== seller;) {
      const from = parent.get(to)!;
      const capacity = get(from, to);
      if (capacity < flow) flow = capacity;
      route.push(from);
      to = from;
    }
    for (let i = route.length - 1; i > 0; i--) {
      const from = route[i];
      const to = route[i - 1];
      set(from, to, get(from, to) - flow);
      set(to, from, get(to, from) + flow);
    }
    path ??= [buyer, ...route.reverse()];
    clearable += flow;
  }
  return { clearable, newCash: amount - clearable, path };
}
