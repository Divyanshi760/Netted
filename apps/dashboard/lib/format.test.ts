import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortHex, formatToken, formatLusd, formatLcol, relativeTime, consensusToUnix, NA } from './format.ts';

test('shortHex truncates and guards empties', () => {
  assert.equal(shortHex('0x1234567890abcdef1234'), '0x123456…1234');
  assert.equal(shortHex(null), NA);
  assert.equal(shortHex(''), NA);
  assert.equal(shortHex('short'), 'short'); // non-hex passthrough
});

test('formatToken: decimal strings are not re-scaled, bigints are', () => {
  // ENS records store human decimals already — must pass through, only re-formatted to 2dp.
  assert.equal(formatToken('18.6', 6), '18.60');
  assert.equal(formatToken('0', 6), '0.00');
  // bigint base units get scaled by decimals
  assert.equal(formatLusd(18_600_000n), '18.60'); // 6 decimals
  assert.equal(formatLcol(200_000_000n), '2.00'); // 8 decimals
});

test('formatToken guards missing values with NA, never a fake number', () => {
  assert.equal(formatToken(null, 6), NA);
  assert.equal(formatToken(undefined, 6), NA);
  assert.equal(formatToken('', 6), NA);
});

test('relativeTime buckets', () => {
  const now = 1_000_000 * 1000;
  assert.equal(relativeTime(1_000_000 - 12, now), '12s ago');
  assert.equal(relativeTime(1_000_000 - 180, now), '3m ago');
  assert.equal(relativeTime(0, now), NA);
  assert.equal(relativeTime(null, now), NA);
});

test('consensusToUnix floors the nanosecond part', () => {
  assert.equal(consensusToUnix('1796421696.123456789'), 1796421696);
});
