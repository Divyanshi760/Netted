import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGraph,
  greedyLong,
  greedyShort,
  bestClearing,
  validateClearing,
  type Address,
  type IOURef,
  type ValidationIOU,
} from '../src/index.js';

const addr = (n: number): Address => `0x${n.toString(16).padStart(40, '0')}` as Address;

interface EdgeSpec {
  debtor: number;
  creditor: number;
  amount: bigint;
  dueAt?: number;
}

function makeIous(specs: EdgeSpec[]): { list: IOURef[]; map: Map<bigint, IOURef> } {
  const list: IOURef[] = specs.map((s, i) => ({
    id: BigInt(i + 1),
    debtor: addr(s.debtor),
    creditor: addr(s.creditor),
    remaining: s.amount,
    createdAt: 100,
    dueAt: s.dueAt ?? 2000,
  }));
  return { list, map: new Map(list.map((i) => [i.id, i])) };
}

function toValidationMap(list: IOURef[]): Map<bigint, ValidationIOU> {
  return new Map(list.map((i) => [i.id, { ...i, state: 'Open', senior: false }]));
}

const OPTS = { roundEndSec: 1000, safetySec: 75 };

// 02 section 6.4 worked check: greedy-long scores 20, greedy-short scores 14.
test('one-report graph: greedy-long = 20, greedy-short = 14', () => {
  const { list, map } = makeIous([
    { debtor: 1, creditor: 2, amount: 10n }, // W->A
    { debtor: 1, creditor: 3, amount: 5n }, // W->R
    { debtor: 1, creditor: 4, amount: 3n }, // W->E
    { debtor: 2, creditor: 5, amount: 3n }, // A->S
    { debtor: 2, creditor: 6, amount: 4n }, // A->Q
    { debtor: 3, creditor: 6, amount: 4n }, // R->Q
    { debtor: 4, creditor: 7, amount: 2n }, // E->T
    { debtor: 6, creditor: 5, amount: 6n }, // Q->S
    { debtor: 5, creditor: 7, amount: 6n }, // S->T
    { debtor: 7, creditor: 1, amount: 4n }, // T->W
  ]);
  const graph = buildGraph(list, 0, OPTS);
  const long = greedyLong(graph, map);
  const short = greedyShort(graph, map);

  assert.equal(long.score, 20n);
  assert.equal(short.score, 14n);
  assert.equal(bestClearing(graph, map).score, 20n);

  const vmap = toValidationMap(list);
  for (const r of [long, short]) {
    const v = validateClearing(r.reductions, vmap, OPTS.roundEndSec, OPTS.safetySec, new Set());
    assert.ok(v.ok, `${r.strategy} must validate`);
    if (v.ok) assert.equal(v.score, r.score);
  }
});

test('2-cycle cancels the smaller leg', () => {
  const { list, map } = makeIous([
    { debtor: 1, creditor: 2, amount: 50n },
    { debtor: 2, creditor: 1, amount: 30n },
  ]);
  const graph = buildGraph(list, 0, OPTS);
  const r = greedyLong(graph, map);
  assert.equal(r.score, 60n);
  assert.deepEqual(r.reductions, [
    { iouId: 1n, amount: 30n },
    { iouId: 2n, amount: 30n },
  ]);
});

test('3-cycle with unequal amounts cancels the minimum leg', () => {
  const { list, map } = makeIous([
    { debtor: 1, creditor: 2, amount: 100n },
    { debtor: 2, creditor: 3, amount: 60n },
    { debtor: 3, creditor: 1, amount: 80n },
  ]);
  const graph = buildGraph(list, 0, OPTS);
  const r = greedyLong(graph, map);
  assert.equal(r.score, 180n);
  assert.deepEqual(r.reductions, [
    { iouId: 1n, amount: 60n },
    { iouId: 2n, amount: 60n },
    { iouId: 3n, amount: 60n },
  ]);
});

test('overdue IOU is excluded so no cycle forms', () => {
  const { list, map } = makeIous([
    { debtor: 1, creditor: 2, amount: 50n },
    { debtor: 2, creditor: 1, amount: 50n, dueAt: 1000 }, // <= cutoff 1075, dropped
  ]);
  const graph = buildGraph(list, 0, OPTS);
  const r = greedyLong(graph, map);
  assert.equal(r.score, 0n);
  assert.equal(r.reductions.length, 0);
});

test('a pair reduction splits across its IOUs earliest-due first', () => {
  const { list, map } = makeIous([
    { debtor: 1, creditor: 2, amount: 30n, dueAt: 1500 },
    { debtor: 1, creditor: 2, amount: 70n, dueAt: 1800 },
    { debtor: 2, creditor: 1, amount: 100n },
  ]);
  const graph = buildGraph(list, 0, OPTS);
  const r = greedyLong(graph, map);
  assert.equal(r.score, 200n);
  assert.deepEqual(r.reductions, [
    { iouId: 1n, amount: 30n },
    { iouId: 2n, amount: 70n },
    { iouId: 3n, amount: 100n },
  ]);
});

test('truncates to MAX_REDUCTIONS by dropping whole cycles and stays valid', () => {
  const specs: EdgeSpec[] = [];
  for (let k = 0; k < 130; k++) {
    const x = 1000 + k * 2;
    specs.push({ debtor: x, creditor: x + 1, amount: 10n });
    specs.push({ debtor: x + 1, creditor: x, amount: 10n });
  }
  const { list, map } = makeIous(specs);
  const graph = buildGraph(list, 0, OPTS);
  const r = greedyLong(graph, map);
  assert.equal(r.reductions.length, 128);
  const v = validateClearing(r.reductions, toValidationMap(list), OPTS.roundEndSec, OPTS.safetySec, new Set());
  assert.ok(v.ok);
});
