import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  buildGraph,
  greedyLong,
  greedyShort,
  shortestCycle,
  toCapacity,
  validateClearing,
  type Address,
  type ClearingResult,
  type IOURef,
  type ValidationIOU,
} from '../src/index.js';

const addr = (n: number): Address => `0x${n.toString(16).padStart(40, '0')}` as Address;
const OPTS = { roundEndSec: 1000, safetySec: 75 };

const edgeArb = fc.record({
  debtor: fc.integer({ min: 1, max: 6 }),
  creditor: fc.integer({ min: 1, max: 6 }),
  amount: fc.bigInt({ min: 1n, max: 20n }),
});

const iousArb = fc
  .array(edgeArb, { minLength: 0, maxLength: 24 })
  .map((edges, i): IOURef[] =>
    edges
      .filter((e) => e.debtor !== e.creditor)
      .map((e, idx) => ({
        id: BigInt(idx + 1),
        debtor: addr(e.debtor),
        creditor: addr(e.creditor),
        remaining: e.amount,
        createdAt: 100,
        dueAt: 2000,
      })),
  );

function validationMap(list: IOURef[]): Map<bigint, ValidationIOU> {
  return new Map(list.map((x) => [x.id, { ...x, state: 'Open', senior: false }]));
}

function residualHasCycle(list: IOURef[], r: ClearingResult): boolean {
  const reducedById = new Map(r.reductions.map((x) => [x.iouId, x.amount]));
  const residual = list.map((x) => ({ ...x, remaining: x.remaining - (reducedById.get(x.id) ?? 0n) }));
  return shortestCycle(toCapacity(buildGraph(residual, 0, OPTS))) !== null;
}

for (const [name, strat] of [
  ['greedy-long', greedyLong],
  ['greedy-short', greedyShort],
] as const) {
  test(`${name}: output validates, conserves, and clears to acyclic`, () => {
    fc.assert(
      fc.property(iousArb, (list) => {
        const graph = buildGraph(list, 0, OPTS);
        const r = strat(graph, new Map(list.map((x) => [x.id, x])));

        if (r.reductions.length === 0) {
          assert.equal(r.score, 0n);
          return;
        }

        const v = validateClearing(r.reductions, validationMap(list), OPTS.roundEndSec, OPTS.safetySec, new Set());
        assert.ok(v.ok, `must validate: ${v.ok ? '' : v.error}`);
        if (v.ok) assert.equal(v.score, r.score);

        // Not truncated (small graphs never hit 128): residual must be acyclic.
        if (r.reductions.length < 128) assert.equal(residualHasCycle(list, r), false);
      }),
      { numRuns: 300 },
    );
  });
}

test('greedy-long scores at least greedy-short on most random graphs', () => {
  let longWins = 0;
  let total = 0;
  fc.assert(
    fc.property(iousArb, (list) => {
      const graph = buildGraph(list, 0, OPTS);
      const map = new Map(list.map((x) => [x.id, x]));
      const long = greedyLong(graph, map);
      const short = greedyShort(graph, map);
      total++;
      if (long.score >= short.score) longWins++;
    }),
    { numRuns: 200 },
  );
  // Reported, not asserted as always-true (02 section 11).
  assert.ok(longWins / total > 0.8, `greedy-long >= greedy-short in ${longWins}/${total}`);
});
