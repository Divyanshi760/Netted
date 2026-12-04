import type { Address, IOURef, Reduction } from './types.js';

export const MAX_REDUCTIONS = 128;
const MAX_UINT256 = (1n << 256n) - 1n;

export interface ValidationIOU extends IOURef {
  state: string; // 'Open' | 'Settled' | 'Cleared' | 'Cancelled' | 'Defaulted'
  senior: boolean;
}

export type ValidateResult =
  | { ok: true; score: bigint }
  | { ok: false; error: string };

// Exact mirror of the contract's _check (01 section 8.3 / Netted.sol _check).
// Error strings equal the Solidity custom error names.
export function validateClearing(
  reds: Reduction[],
  ious: Map<bigint, ValidationIOU>,
  roundEndSec: number,
  clearSafetySec: number,
  defaulted: Set<Address>,
): ValidateResult {
  if (reds.length === 0 || reds.length > MAX_REDUCTIONS) return { ok: false, error: 'TooManyReductions' };

  const cutoff = roundEndSec + clearSafetySec;
  const incoming = new Map<Address, bigint>();
  const outgoing = new Map<Address, bigint>();
  let score = 0n;

  for (let i = 0; i < reds.length; i++) {
    const r = reds[i];
    if (i !== 0 && r.iouId <= reds[i - 1].iouId) return { ok: false, error: 'NotSorted' };
    const iou = ious.get(r.iouId);
    if (!iou || iou.state !== 'Open') return { ok: false, error: 'IOUNotOpen' };
    if (iou.senior) return { ok: false, error: 'SeniorNotClearable' };
    if (iou.dueAt <= cutoff) return { ok: false, error: 'Overdue' };
    if (r.amount <= 0n || r.amount > iou.remaining) return { ok: false, error: 'ExceedsRemaining' };
    if (defaulted.has(iou.debtor) || defaulted.has(iou.creditor)) return { ok: false, error: 'PartyInDefault' };
    if (r.amount > MAX_UINT256 - score) return { ok: false, error: 'InvalidAmount' };
    score += r.amount;
    outgoing.set(iou.debtor, (outgoing.get(iou.debtor) ?? 0n) + r.amount);
    incoming.set(iou.creditor, (incoming.get(iou.creditor) ?? 0n) + r.amount);
  }

  for (const node of new Set([...incoming.keys(), ...outgoing.keys()])) {
    if ((incoming.get(node) ?? 0n) !== (outgoing.get(node) ?? 0n)) return { ok: false, error: 'NotConserved' };
  }

  return { ok: true, score };
}
