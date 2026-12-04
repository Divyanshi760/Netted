import { LUSD, max } from '../config.js';
import type { Snapshot, SnapshotMember } from '../state/snapshot.js';

export function creditFeatures(s: Snapshot, m: SnapshotMember) {
  const member = m.address;
  const ltv = m.collateralValue ? Math.min(1, Number(m.outstanding) / Number(m.collateralValue)) : 1;
  const cancelled = s.open.filter(i => i.debtor === member).reduce((sum, i) => sum + (s.reduced.get(i.id) ?? 0n), 0n);
  const loopShare = m.outstanding ? Number(cancelled) / Number(m.outstanding) : 0.5;
  const defaulted = s.defaultedVolume.get(member.toLowerCase()) ?? 0n;
  const repayScore = Number(m.settledVolume + 10n * LUSD) / Number(m.settledVolume + defaulted + 20n * LUSD);
  return { collateralValue: m.collateralValue, cash: m.cash, ageSec: s.nowSec - Number(m.joinedAt),
    ltv, loopShare, defaulted, repayScore };
}

export function memberFeatures(s: Snapshot, m: SnapshotMember) {
  const member = m.address;
  const liquidity = [120, 300].map(horizonSec => {
    const until = s.nowSec + horizonSec;
    const due = s.open.filter(iou => iou.dueAt <= until);
    const dues = due.filter(iou => iou.debtor === member).reduce((sum, iou) => sum + iou.remaining, 0n);
    const receivables = due.filter(iou => iou.creditor === member).reduce((sum, iou) => sum + iou.remaining, 0n);
    const forecast = (s.stress.external.get(member) ?? []).filter(event => event.atSec >= s.nowSec && event.atSec <= until)
      .reduce((sum, event) => sum + event.amount, 0n);
    const inflows = receivables * 9n / 10n + forecast;
    return { horizonSec, dues, inflows, projectedShortfall: max(0n, dues - m.cash - inflows) };
  });
  return { ...creditFeatures(s, m), liquidity };
}
