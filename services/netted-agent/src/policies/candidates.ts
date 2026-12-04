import type { Address } from '@netted/shared';
import { LUSD } from '../config.js';
import type { Action } from '../exec/adapter.js';
import { quoteOut, withinLiquidationImpact } from '../features/market.js';
import type { Snapshot } from '../state/snapshot.js';
import { canLiquidate, liquidationCap, minimumSwapOut } from './guardrails.js';

export type Candidate = { id: string; action?: Action; reason: string };
export type Decision = { kind: string; subject: Address; inputs: object; candidates: Candidate[]; close?: boolean };

export interface PolicyMemory {
  lastCredit: ReadonlyMap<Address, number>;
  loans: readonly { at: number; principal: bigint }[];
  waits: ReadonlyMap<Address, number>;
  lastSaleSpot: ReadonlyMap<Address, bigint>;
  medianVol: number;
  creditTick: boolean;
  purchasedForecasts?: ReadonlySet<Address>;
}

export type DefaultSnapshot = Pick<Snapshot, 'members' | 'ious' | 'nowSec' | 'params'
  | 'gracePeriod' | 'reserves' | 'spot' | 'vol5m'>;

export function defaultCandidates(s: DefaultSnapshot, policy: 'ai' | 'fixed',
  memory?: Pick<PolicyMemory, 'lastSaleSpot' | 'waits' | 'medianVol'>): Decision[] {
  const { nowSec, params } = s;
  const decisions: Decision[] = [];
  for (const m of s.members) {
    const member = m.address;
    const debts = s.ious.filter(i => i.debtor === member);
    const trigger = debts.find(i => i.state === 1 && i.remaining > 0n && nowSec > Number(i.dueAt) + s.gracePeriod);
    let candidates: Candidate[] = [];
    let close = false;
    let inputs: object = {};
    if ((m.status === 1 || m.status === 2) && trigger) {
      inputs = { iouId: trigger.id, dueAt: trigger.dueAt, gracePeriod: s.gracePeriod, remaining: trigger.remaining };
      candidates = [{ id: 'default', action: { kind: 'declare_default', member, iouId: trigger.id }, reason: `IOU ${trigger.id} is unpaid after its grace period.` }];
    } else if (m.status === 3) {
      const claims = debts.filter(i => i.state === 4).reduce((sum, i) => sum + i.remaining, 0n);
      inputs = { claims, seized: m.seized, recoveryPot: m.recoveryPot };
      if (m.seized === 0n || (policy === 'ai' && m.recoveryPot >= claims)) {
        const openReceivables = s.ious.some(i => i.creditor === member && !i.released);
        if (m.seized || m.recoveryPot || !openReceivables) {
          candidates = [{ id: 'recover', action: { kind: 'recovery', member }, reason: 'Distribute the available recovery proceeds and return any unsold collateral.' }];
        }
      } else if (s.reserves && (canLiquidate(m, nowSec, params))) {
        const [lcol, lusd] = s.reserves;
        if (lcol > 0n && lusd > 0n) {
          const cap = liquidationCap(m, params);
          const needed = claims - m.recoveryPot;
          let chunk = cap;
          if (policy === 'ai') {
            // Limit post-trade spot movement and sell only enough to cover the unpaid claims.
            let low = 0n;
            let high = cap;
            while (low < high) {
              const size = (low + high + 1n) / 2n;
              if (withinLiquidationImpact(size, lcol, lusd) && quoteOut(size - 1n, lcol, lusd) < needed) low = size;
              else high = size - 1n;
            }
            chunk = low;
          }
          if (chunk > 0n && quoteOut(chunk, lcol, lusd) > 0n) {
            const sell = (size: bigint): Candidate => {
              const output = quoteOut(size, lcol, lusd);
              return { id: `sell_${size}`, action: { kind: 'liquidation', member, lcolIn: size,
                minOut: minimumSwapOut(output, params), deadline: nowSec + 60 },
                reason: `Sell ${size} LCOL base units for an estimated ${output} LUSD base units.` };
            };
            inputs = { ...inputs, cap, chunk, quoteOut: quoteOut(chunk, lcol, lusd) };
            candidates = [sell(chunk)];
            if (policy === 'ai' && chunk > 1n && quoteOut(chunk / 2n, lcol, lusd) > 0n) candidates.push(sell(chunk / 2n));
            const lastSpot = memory?.lastSaleSpot.get(member);
            if (policy === 'ai' && memory && lastSpot && s.spot * 100n < lastSpot * 98n && s.vol5m > memory.medianVol
              && (memory.waits.get(member) ?? 0) < 3) {
              candidates.unshift({ id: 'wait', reason: 'Volatility exceeds its recent median and spot fell more than 2% since the last sale.' });
              close = true;
            }
          }
        }
      }
    } else if (m.status === 4) {
      const unpaid = debts.find(i => i.state === 4 && i.remaining > 0n);
      if (unpaid) {
        inputs = { iouId: unpaid.id, remaining: unpaid.remaining };
        candidates = [{ id: 'write_off', action: { kind: 'write_off', member, iouId: unpaid.id },
          reason: `The debtor exited with IOU ${unpaid.id} unpaid.` }];
      }
    }
    if (candidates.length) decisions.push({ kind: candidates.find(c => c.action)!.action!.kind, subject: member, inputs, candidates, close });
  }

  return decisions;
}

export function bridgeCandidate(member: Address, principal: bigint, durationSec: number, incoming: bigint, boughtForecast: boolean): Candidate {
  return {
    id: 'bridge', action: { kind: 'bridge_loan', member, principal, durationSec },
    reason: `A ${Number(principal) / Number(LUSD)} LUSD bridge covers the projected deadlines. ${boughtForecast ? 'The purchased forecast and eligible receivables show' : 'Eligible receivables show'} ${Number(incoming) / Number(LUSD)} LUSD for repayment.`,
  };
}

export function creditCandidates(member: Address, options: {
  limit: bigint; target: bigint; ltv: number; uncovered: boolean; close: boolean;
}): Candidate[] {
  const { limit, target, ltv, uncovered, close } = options;
  const change: Candidate = {
    id: 'change', action: { kind: 'credit_limit', member, limit },
    reason: uncovered ? 'Projected payments have an uncovered shortfall.'
      : `Projected target is ${Number(target) / Number(LUSD)} LUSD with LTV ${(ltv * 100).toFixed(1)}%.`,
  };
  return close ? [change, { id: 'keep', reason: 'The target is close to the hysteresis threshold.' }] : [change];
}
