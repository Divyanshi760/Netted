import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memberToRecords, formatRecords, exceedsTolerance, MEMBER_STATUS, type Member } from '../src/sync.js';

const member = (status: number, creditLimit = 0n, outstanding = 0n, deposit = 0n): Member =>
  ({ status, joinedAt: 0n, deposit, creditLimit, outstanding, settledVolume: 0n });

test('maps every MemberStatus, Exited → pruned', () => {
  assert.deepEqual(MEMBER_STATUS, ['none', 'active', 'at_risk', 'in_default', 'pruned']);
  assert.equal(memberToRecords(member(1), 10).status, 'active');
  assert.equal(memberToRecords(member(2), 10).status, 'at_risk');
  assert.equal(memberToRecords(member(3), 10).status, 'in_default');
  assert.equal(memberToRecords(member(4), 10).status, 'pruned'); // Exited
  assert.equal(memberToRecords(member(0), 10).status, 'none');
});

test('records carry raw values and the observed timestamp', () => {
  const r = memberToRecords(member(1, 100_000_000n, 2_000_000n, 500_000_000n), 1700);
  assert.equal(r.creditLimit, 100_000_000n);
  assert.equal(r.updatedAt, 1700);
});

test('formats human-readable decimals: LUSD 6dp, LCOL 8dp', () => {
  const r = memberToRecords(member(1, 100_500_000n, 0n, 1_050_000_000n), 1700);
  const text = formatRecords(r);
  assert.equal(text['netted.status'], 'active');
  assert.equal(text['netted.creditLimit'], '100.5');  // 100_500_000 / 1e6
  assert.equal(text['netted.outstanding'], '0');
  assert.equal(text['netted.deposit'], '10.5');        // 1_050_000_000 / 1e8
  assert.equal(text['netted.updatedAt'], '1700');
});

test('10% tolerance boundary and zero transitions', () => {
  assert.equal(exceedsTolerance(100n, 100n), false);
  assert.equal(exceedsTolerance(100n, 105n), false); // 5%
  assert.equal(exceedsTolerance(100n, 110n), false); // exactly 10% is not "more than"
  assert.equal(exceedsTolerance(100n, 111n), true);  // >10%
  assert.equal(exceedsTolerance(0n, 1n), true);      // 0 → non-zero
  assert.equal(exceedsTolerance(0n, 0n), false);
});
