import { formatUnits, parseUnits } from 'viem';

export const LUSD_DECIMALS = 6;
export const LCOL_DECIMALS = 8;

/** enum MemberStatus { None, Active, AtRisk, InDefault, Exited } → ENS values. */
export const MEMBER_STATUS = ['none', 'active', 'at_risk', 'in_default', 'pruned'] as const;

export interface Member {
  status: number; // MemberStatus enum index
  joinedAt: bigint;
  deposit: bigint; // LCOL base units
  creditLimit: bigint; // LUSD base units
  outstanding: bigint; // LUSD base units
  settledVolume: bigint;
}

export const NUMERIC_KEYS = ['creditLimit', 'outstanding', 'deposit'] as const;
export type NumericKey = (typeof NUMERIC_KEYS)[number];

const NUMERIC_DECIMALS: Record<NumericKey, number> = {
  creditLimit: LUSD_DECIMALS,
  outstanding: LUSD_DECIMALS,
  deposit: LCOL_DECIMALS,
};

/** Raw record values: bigint base units for numerics. */
export interface MemberRecords {
  status: string;
  creditLimit: bigint;
  outstanding: bigint;
  deposit: bigint;
  updatedAt: number; // unix seconds
}

export const ENS_KEY: Record<keyof MemberRecords, string> = {
  status: 'netted.status',
  creditLimit: 'netted.creditLimit',
  outstanding: 'netted.outstanding',
  deposit: 'netted.deposit',
  updatedAt: 'netted.updatedAt',
};

export function memberToRecords(m: Member, observedAtSec: number): MemberRecords {
  return {
    status: MEMBER_STATUS[m.status] ?? 'none',
    creditLimit: m.creditLimit,
    outstanding: m.outstanding,
    deposit: m.deposit,
    updatedAt: observedAtSec,
  };
}

/** Render raw values to the human-readable text written to ENS. */
export function formatRecords(r: Partial<MemberRecords>): Record<string, string> {
  const out: Record<string, string> = {};
  if (r.status !== undefined) out[ENS_KEY.status] = r.status;
  if (r.creditLimit !== undefined) out[ENS_KEY.creditLimit] = formatUnits(r.creditLimit, LUSD_DECIMALS);
  if (r.outstanding !== undefined) out[ENS_KEY.outstanding] = formatUnits(r.outstanding, LUSD_DECIMALS);
  if (r.deposit !== undefined) out[ENS_KEY.deposit] = formatUnits(r.deposit, LCOL_DECIMALS);
  if (r.updatedAt !== undefined) out[ENS_KEY.updatedAt] = String(r.updatedAt);
  return out;
}

/** Parse ENS text back to raw, for seeding the cache on startup. Unparseable values are dropped. */
export function parseRecords(text: Partial<Record<string, string | null | undefined>>): Partial<MemberRecords> {
  const out: Partial<MemberRecords> = {};
  const status = text[ENS_KEY.status];
  if (status) out.status = status;
  for (const key of NUMERIC_KEYS) {
    const value = text[ENS_KEY[key]];
    if (value === undefined || value === null || value === '') continue;
    try {
      out[key] = parseUnits(value, NUMERIC_DECIMALS[key]);
    } catch {
      // leave unset so the reconcile repairs it
    }
  }
  const updatedAt = text[ENS_KEY.updatedAt];
  if (updatedAt && /^\d+$/.test(updatedAt)) out.updatedAt = Number(updatedAt);
  return out;
}

/** Relative-change test shared by the throttle and the reconcile. Default 10% = 1000 bps. */
export function exceedsTolerance(prev: bigint, next: bigint, bps = 1000): boolean {
  if (prev === next) return false;
  if (prev === 0n) return true;
  const diff = next > prev ? next - prev : prev - next;
  return diff * 10_000n > prev * BigInt(bps);
}
