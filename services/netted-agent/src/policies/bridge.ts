import { bridgeEffect, cascade, peakDeficit, type StressResult } from '@netted/graph';
import type { Address } from '@netted/shared';
import { BPS, LUSD, max, min } from '../config.js';
import { quoteOut } from '../features/market.js';
import type { Snapshot, SnapshotMember } from '../state/snapshot.js';
import { bridgeCandidate, type Decision, type PolicyMemory } from './candidates.js';
import { canBridge } from './guardrails.js';

function evaluateBridge(s: Snapshot, member: Address, failed: ReadonlySet<Address>, boughtForecast: boolean) {
  const maxDue = s.nowSec + Number(s.params[8]);
  const sources = [
    ...(boughtForecast ? s.stress.external.get(member) ?? [] : []),
    ...s.stress.ious.filter(iou => iou.creditor === member && !failed.has(iou.debtor))
      .map(iou => ({ atSec: iou.dueAt, amount: iou.remaining })),
  ].filter(source => source.atSec >= s.nowSec && source.atSec <= maxDue && source.amount > 0n)
    .sort((a, b) => a.atSec - b.atSec);
  let incoming = 0n;
  const increment = LUSD / 10n;
  for (const source of sources) {
    incoming += source.amount;
    const due = Math.min(maxDue, source.atSec + 60);
    const deficit = peakDeficit(s.stress, member, due);
    const principal = (deficit + increment - 1n) / increment * increment;
    const fee = principal * BigInt(s.params[7]) / BPS;
    if (!principal || incoming < principal + fee || source.atSec > due) continue;
    const effect = bridgeEffect(s.stress, member, principal, due);
    if (effect.repaid) return { principal, fee, due, source, incoming, effect };
  }
}

function defaultCost(s: Snapshot, member: SnapshotMember) {
  const [lcol, lusd] = s.reserves ?? [0n, 0n];
  const liquidationLoss = lcol > 0n && lusd > 0n
    ? max(0n, member.collateralValue - quoteOut(member.deposit, lcol, lusd))
    : member.collateralValue * 5n / 100n;
  return liquidationLoss + 5n * LUSD + cascade(s.stress, member.address).loss;
}

export function planBridges(s: Snapshot, active: SnapshotMember[], stress: StressResult, memory: PolicyMemory) {
  const covered = new Set<Address>();
  const failed = new Set(stress.defaults.map(item => item.member));
  const ranked = active.flatMap(member => {
    const shortfall = stress.firstShortfall.get(member.address);
    return shortfall ? [{ member, shortfall }] : [];
  }).sort((a, b) => a.shortfall.atSec - b.shortfall.atSec);
  let decision: Decision | undefined;
  for (const { member: m, shortfall } of ranked) {
    const member = m.address;
    const overdue = s.open.some(iou => iou.debtor === member && iou.remaining > 0n
      && iou.dueAt + s.gracePeriod < s.nowSec);
    if (covered.has(member) || overdue) continue;
    const boughtForecast = memory.purchasedForecasts?.has(member) ?? false;
    const loan = evaluateBridge(s, member, failed, boughtForecast);
    if (!loan) continue;
    const { principal, fee, due, source, incoming, effect } = loan;
    if (effect.pDefaultAfter === 0) {
      covered.add(member);
      for (const saved of effect.cascadeAvoided) covered.add(saved);
    }

    const firstDue = shortfall.atSec - s.stress.gracePeriod;
    if (decision || !canBridge(s, m, { principal, fee, due, firstDue }, memory.loans)) continue;
    const cost = defaultCost(s, m);
    const senior = s.open.filter(iou => iou.debtor === member && iou.senior)
      .reduce((total, iou) => total + iou.remaining, 0n);
    const haircutBps = BigInt(Math.round((s.stress.liquidationHaircut ?? 0.05) * Number(BPS)));
    const recoveryBps = min(BPS, m.collateralValue * (BPS - haircutBps) / (senior + principal));
    const lossNone = BigInt(effect.pDefaultBefore) * cost;
    const lossBridge = BigInt(effect.pDefaultAfter) * (cost + principal * (BPS - recoveryBps) / BPS);
    const benefit = lossNone - lossBridge + fee;
    if (benefit <= 0n || effect.pDefaultBefore === 0) continue;
    const forecastSupportsRepayment = boughtForecast && (s.stress.external.get(member) ?? [])
      .some(event => event.atSec >= s.nowSec && event.atSec <= source.atSec && event.amount > 0n);
    const bridge = bridgeCandidate(member, principal, due - s.nowSec, incoming, forecastSupportsRepayment);
    const close = lossNone > 0n && (lossNone - lossBridge) * 4n <= lossNone;
    decision = {
      kind: 'bridge_loan', subject: member, close,
      inputs: { principal, due, repayAt: source.atSec, incoming, ...effect, lossNone, lossBridge, benefit },
      candidates: close ? [bridge, { id: 'noop', reason: 'The forecasted loss reduction is marginal.' }] : [bridge],
    };
  }
  return { decision, covered };
}
