import { BPS, LUSD, max, min } from '../config.js';
import { creditFeatures } from '../features/member.js';
import type { Snapshot, SnapshotMember } from '../state/snapshot.js';
import { creditCandidates, type Decision } from './candidates.js';
import { boundedCreditRaise } from './guardrails.js';

export function planCredit(snapshot: Snapshot, m: SnapshotMember,
  { uncovered = false, cascadeSize = 0 } = {}): Decision | undefined {
  if (m.status !== 1 && m.status !== 2) return;
  const { params } = snapshot;
  const member = m.address;
  const { ageSec, ltv, loopShare, defaulted, repayScore } = creditFeatures(snapshot, m);
  const maintenance = params[2] / 10_000;
  const risk = uncovered || ltv > maintenance * 0.8 || defaulted > 0n || m.status === 2 || snapshot.drift5m < -0.1;
  const score = 0.35 * Math.min(1, ltv / (maintenance || 1)) + 0.25 * (1 - loopShare)
    + 0.2 * (1 - repayScore) + 0.2 * Math.min(1, cascadeSize / 3);
  const base = m.collateralValue * BigInt(params[0]) / BPS;
  const seasoned = m.settledVolume >= 20n * LUSD && ageSec >= 300;
  let target = m.collateralValue * BigInt(Math.min(params[1], Math.max(1500, Math.floor(params[1] * (1 - score))))) / BPS;
  if (!risk) target = max(base, target);
  if (!seasoned) target = min(base, target);
  const old = m.creditLimit;
  const limit = uncovered ? min(old, m.outstanding) : target * 10n < old * 9n ? target
    : seasoned && target * 10n > old * 11n ? boundedCreditRaise(m, target, params) : old;
  if (limit === old) return;
  const close = !uncovered && old > 0n && Math.abs(Number(target - old) / Number(old)) <= 0.11;
  return {
    kind: 'credit_limit', subject: member, close,
    inputs: { ltv, loopShare, repayScore, cascadeSize, old, target },
    candidates: creditCandidates(member, { limit, target, ltv, uncovered, close }),
  };
}
