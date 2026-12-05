import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph, buildObligationGraph } from './graph.ts';
import type { NettedEvent } from './netted.ts';

const A = '0xaaaa000000000000000000000000000000000000';
const B = '0xbbbb000000000000000000000000000000000000';
const C = '0xcccc000000000000000000000000000000000000';

let n = 0;
function ev(eventName: string, args: Record<string, unknown>): NettedEvent {
  const i = n++;
  return { key: `k${i}`, eventName, args, txHash: `0x${i}`, at: i, logIndex: i, blockNumber: 1 };
}

test('buildGraph aggregates multiple IOUs between the same pair into one edge', () => {
  const g = buildGraph([
    ev('IOUIssued', { id: 1n, debtor: A, creditor: B, amount: 10_000_000n }),
    ev('IOUIssued', { id: 2n, debtor: A, creditor: B, amount: 5_000_000n }),
  ]);
  assert.equal(g.edges.length, 1);
  assert.equal(g.edges[0].amount, 15_000_000n);
  assert.deepEqual(g.nodes.sort(), [A, B].sort());
  assert.equal(g.totalOpen, 15_000_000n);
});

test('reductions and settlement lower the edge; fully-cleared IOUs drop out', () => {
  const g = buildGraph([
    ev('IOUIssued', { id: 1n, debtor: A, creditor: B, amount: 10_000_000n }),
    ev('IOUReduced', { id: 1n, amount: 4_000_000n, remaining: 6_000_000n }),
    ev('IOUIssued', { id: 2n, debtor: B, creditor: C, amount: 8_000_000n }),
    ev('IOUSettled', { id: 2n, amount: 8_000_000n, remaining: 0n }), // fully gone
  ]);
  assert.equal(g.edges.length, 1);
  assert.equal(g.edges[0].source, A);
  assert.equal(g.edges[0].amount, 6_000_000n);
});

test('a declared default marks the debtor edges as claims', () => {
  const g = buildGraph([
    ev('IOUIssued', { id: 1n, debtor: A, creditor: B, amount: 10_000_000n }),
    ev('DefaultDeclared', { member: A, iouId: 1n, seized: 0n }),
  ]);
  assert.equal(g.edges[0].claim, true);
});

test('order independence: deltas resolve to the same remaining regardless of fetch order', () => {
  const forward = buildGraph([
    ev('IOUIssued', { id: 1n, debtor: A, creditor: B, amount: 10_000_000n }),
    ev('IOUReduced', { id: 1n, amount: 3_000_000n, remaining: 7_000_000n }),
  ]);
  n = 0;
  const reversedFetch = buildGraph([
    { ...ev('IOUReduced', { id: 1n, amount: 3_000_000n, remaining: 7_000_000n }), blockNumber: 2, logIndex: 1 },
    { ...ev('IOUIssued', { id: 1n, debtor: A, creditor: B, amount: 10_000_000n }), blockNumber: 1, logIndex: 0 },
  ]);
  assert.equal(forward.edges[0].amount, reversedFetch.edges[0].amount);
});

test('authoritative remaining balances omit recovered claims and include unpaid claims', () => {
  const graph = buildObligationGraph([
    { debtor: A, creditor: B, remaining: 0n, claim: true },
    { debtor: A, creditor: C, remaining: 200_000n, claim: true },
    { debtor: B, creditor: C, remaining: 3_000_000n, claim: false },
  ]);
  assert.equal(graph.edges.length, 2);
  assert.equal(graph.totalOpen, 3_200_000n);
  assert.equal(graph.edges.find(edge => edge.source === A)?.claim, true);
});
