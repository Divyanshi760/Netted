import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateClearing, type Address, type Reduction, type ValidationIOU } from '../src/index.js';

const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/clearing-vectors.json', import.meta.url)), 'utf8'),
);

interface RawIOU {
  id: string;
  debtor: string;
  creditor: string;
  remaining: string;
  createdAt: number;
  dueAt: number;
  state: string;
  senior: boolean;
}

const ious = new Map<bigint, ValidationIOU>();
for (const r of fixture.ious as RawIOU[]) {
  ious.set(BigInt(r.id), {
    id: BigInt(r.id),
    debtor: r.debtor as Address,
    creditor: r.creditor as Address,
    remaining: BigInt(r.remaining),
    createdAt: r.createdAt,
    dueAt: r.dueAt,
    state: r.state,
    senior: r.senior,
  });
}

for (const c of fixture.cases as Array<{
  name: string;
  reds: [string, string][];
  defaulted: string[];
  expect: { ok: boolean; score?: string; error?: string };
}>) {
  test(`vector: ${c.name}`, () => {
    const reds: Reduction[] = c.reds.map(([id, amount]) => ({ iouId: BigInt(id), amount: BigInt(amount) }));
    const defaulted = new Set<Address>(c.defaulted as Address[]);
    const result = validateClearing(reds, ious, fixture.roundEndSec, fixture.clearSafetySec, defaulted);
    assert.equal(result.ok, c.expect.ok);
    if (result.ok) {
      assert.equal(result.score, BigInt(c.expect.score!));
    } else {
      assert.equal(result.error, c.expect.error);
    }
  });
}
