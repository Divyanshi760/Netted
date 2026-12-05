import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getAddress, type Address } from 'viem';
import { createWriteQueue } from '../src/queue.js';
import { memberToRecords, type Member, type MemberRecords } from '../src/sync.js';
import { onMemberEvent } from '../src/events.js';

const INTERVAL = 180;
const base = (over: Partial<MemberRecords> = {}): MemberRecords =>
  ({ status: 'active', creditLimit: 100_000_000n, outstanding: 0n, deposit: 0n, updatedAt: 1000, ...over });
const queue = () => createWriteQueue({ numericIntervalSec: INTERVAL, now: () => 10_000 });

test('reconcile on an in-sync state emits zero writes', () => {
  const q = queue();
  q.seed('a.netted.eth', base());
  q.offerReconcile('a.netted.eth', base());
  assert.equal(q.next('normal'), null);
});

test('reconcile writes a >10% numeric drift but ignores a <10% one', () => {
  const small = queue();
  small.seed('a.netted.eth', base());
  small.offerReconcile('a.netted.eth', base({ creditLimit: 105_000_000n })); // +5%
  assert.equal(small.next('normal'), null);

  const big = queue();
  big.seed('a.netted.eth', base());
  big.offerReconcile('a.netted.eth', base({ creditLimit: 120_000_000n })); // +20%
  const w = big.next('normal');
  assert.equal(w!.records.creditLimit, 120_000_000n);
  assert.equal(w!.records.status, undefined);
});

test('reconcile repairs a status drift', () => {
  const q = queue();
  q.seed('a.netted.eth', base());
  q.offerReconcile('a.netted.eth', base({ status: 'in_default' }));
  const w = q.next('normal');
  assert.equal(w!.records.status, 'in_default');
});

test('reconcile ignores an updatedAt-only difference (no flapping)', () => {
  const q = queue();
  q.seed('a.netted.eth', base({ updatedAt: 1000 }));
  q.offerReconcile('a.netted.eth', base({ updatedAt: 9999 })); // only updatedAt moved
  assert.equal(q.next('normal'), null);
});

const ADDR = getAddress('0x75de78d318b7bfd04b919f544807b2cae45a0296');

function eventDeps(q: ReturnType<typeof queue>, truth: Member, map: (a: Address) => string | null) {
  return {
    labelOf: map,
    nameOf: (label: string) => `${label}.netted.eth`,
    getMember: async () => truth,
    queue: q,
  };
}

test('a lying event payload is ignored; the getMember value is written', async () => {
  const q = queue();
  q.seed('render.netted.eth', base({ creditLimit: 0n }));
  const truth: Member = { status: 1, joinedAt: 0n, deposit: 0n, creditLimit: 50_000_000n, outstanding: 0n, settledVolume: 0n };
  await onMemberEvent('credit.limit', { member: ADDR, limit: '999999999999', creditLimit: '999999999999' },
    eventDeps(q, truth, (a) => (a.toLowerCase() === ADDR.toLowerCase() ? 'render' : null)));
  const w = q.next('normal');
  assert.ok(w, 'expected a queued write from the event trigger');
  assert.equal(w!.records.creditLimit, 50_000_000n); // getMember value, not the payload
});

test('an event for an unmapped address is ignored', async () => {
  const q = queue();
  const truth: Member = { status: 1, joinedAt: 0n, deposit: 0n, creditLimit: 50_000_000n, outstanding: 0n, settledVolume: 0n };
  let read = false;
  await onMemberEvent('credit.limit', { member: ADDR }, {
    labelOf: () => null, // not in the fleet map
    nameOf: (label: string) => `${label}.netted.eth`,
    getMember: async () => { read = true; return truth; },
    queue: q,
  });
  assert.equal(read, false, 'must not even read getMember for an unmapped address');
  assert.equal(q.next('normal'), null);
});

test('a pruned label is not reconciled back to active (chain still reports Active)', () => {
  const q = queue();
  q.seed('editor.netted.eth', base({ status: 'pruned' }));
  q.setPruned(['editor.netted.eth']);
  q.offerReconcile('editor.netted.eth', base({ status: 'active' })); // getMember still returns Active
  assert.equal(q.next('normal'), null, 'pruned member must not be written back');
});

test('a pruned label also drops event-triggered offers', async () => {
  const q = queue();
  q.seed('editor.netted.eth', base({ status: 'pruned' }));
  q.setPruned(['editor.netted.eth']);
  const truth: Member = { status: 1, joinedAt: 0n, deposit: 0n, creditLimit: 50_000_000n, outstanding: 0n, settledVolume: 0n };
  await onMemberEvent('status.changed', { member: ADDR },
    eventDeps(q, truth, (a) => (a.toLowerCase() === ADDR.toLowerCase() ? 'editor' : null)));
  assert.equal(q.next('normal'), null, 'pruned member must not be written from an event either');
});

test('a regrown label (not pruned) still reconciles normally', () => {
  const q = queue();
  q.setPruned(['editor.netted.eth']);                 // editor pruned
  q.seed('editor-2.netted.eth', base({ status: 'none' }));
  q.offerReconcile('editor-2.netted.eth', base({ status: 'active' }));
  assert.equal(q.next('normal')!.records.status, 'active', 'the replacement must still sync');
});

test('memberToRecords derives solely from the Member struct', () => {
  const r = memberToRecords({ status: 3, joinedAt: 0n, deposit: 7n, creditLimit: 9n, outstanding: 5n, settledVolume: 0n }, 42);
  assert.deepEqual(r, { status: 'in_default', creditLimit: 9n, outstanding: 5n, deposit: 7n, updatedAt: 42 });
});
