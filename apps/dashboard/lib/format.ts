/**
 * Pure formatting helpers. No React, no network — unit-tested in format.test.ts.
 * Big integers stay strings/bigint until the moment of display (never floats for sums).
 */
import { formatUnits } from 'viem';

export const LUSD_DECIMALS = 6;
export const LCOL_DECIMALS = 8;

/** Placeholder shown for an empty or failed read. Never a fake number. */
export const NA = 'not available';

/** Shorten a hex address/hash to 0x1234…abcd. Returns NA for empty input. */
export function shortHex(value: string | null | undefined, lead = 6, tail = 4): string {
  if (!value) return NA;
  if (!value.startsWith('0x') || value.length <= lead + tail + 2) return value;
  return `${value.slice(0, 2 + lead)}…${value.slice(-tail)}`;
}

/**
 * Format a base-unit amount for display with a fixed decimal count (default 2).
 * Accepts bigint or a decimal-string already in token units (the ENS records store decimals).
 */
export function formatToken(
  value: bigint | string | null | undefined,
  decimals: number,
  display = 2,
): string {
  if (value === null || value === undefined || value === '') return NA;
  let asDecimal: string;
  if (typeof value === 'bigint') {
    asDecimal = formatUnits(value, decimals);
  } else {
    // ENS records already hold a human decimal string (e.g. "18.6"); don't re-scale it.
    asDecimal = value;
  }
  const n = Number(asDecimal);
  if (!Number.isFinite(n)) return value.toString();
  return n.toLocaleString('en-US', { minimumFractionDigits: display, maximumFractionDigits: display });
}

export const formatLusd = (v: bigint | string | null | undefined) => formatToken(v, LUSD_DECIMALS);
export const formatLcol = (v: bigint | string | null | undefined) => formatToken(v, LCOL_DECIMALS);

/** Unix seconds -> short relative "12s ago" / "3m ago" / absolute fallback. */
export function relativeTime(unixSeconds: number | string | null | undefined, now = Date.now()): string {
  if (unixSeconds === null || unixSeconds === undefined || unixSeconds === '') return NA;
  const t = typeof unixSeconds === 'string' ? Number(unixSeconds) : unixSeconds;
  if (!Number.isFinite(t) || t <= 0) return NA;
  const diff = Math.floor(now / 1000) - Math.floor(t);
  if (diff < 0) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

/** Hedera consensus timestamp "1796421696.123456789" -> unix seconds number. */
export function consensusToUnix(ts: string): number {
  return Math.floor(Number(ts));
}

/** ISO-ish UTC string from unix seconds, for tooltips. */
export function isoUtc(unixSeconds: number | string | null | undefined): string {
  if (unixSeconds === null || unixSeconds === undefined || unixSeconds === '') return NA;
  const t = typeof unixSeconds === 'string' ? Number(unixSeconds) : unixSeconds;
  if (!Number.isFinite(t) || t <= 0) return NA;
  return new Date(t * 1000).toISOString().replace('.000Z', 'Z');
}
