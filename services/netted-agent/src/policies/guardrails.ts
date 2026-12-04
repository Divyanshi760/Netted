import { BPS, LUSD, min, max, type SnapshotParams } from '../config.js';
import type { Action } from '../exec/adapter.js';
import { quoteOut } from '../features/market.js';
import type { Snapshot, SnapshotMember } from '../state/snapshot.js';
import type { Decision, PolicyMemory } from './candidates.js';

export function boundedCreditRaise(member: SnapshotMember, target: bigint, params: SnapshotParams) {
  const step = max(member.creditLimit * BigInt(params[3]) / BPS, params[4]);
  return min(min(target, member.creditLimit + step), member.collateralValue * BigInt(params[1]) / BPS);
}

export function canBridge(s: Snapshot, m: SnapshotMember,
  terms: { principal: bigint; fee: bigint; due: number; firstDue: number }, loans: PolicyMemory['loans']) {
  const { nowSec, params } = s;
  const { principal, fee, due, firstDue } = terms;
  const member = m.address;
  const senior = s.open.filter(i => i.debtor === member && i.senior).reduce((sum, i) => sum + i.remaining, 0n);
  const lent = loans.filter(loan => loan.at > nowSec - 3600).reduce((sum, loan) => sum + loan.principal, 0n);
  return firstDue <= nowSec + 120 && firstDue + s.stress.gracePeriod >= nowSec && due > nowSec
    && due - nowSec <= Number(params[8]) && principal > 0n && principal <= params[5]
    && senior + principal <= params[6] && s.fund - principal >= 50n * LUSD
    && principal + lent <= (s.fund + lent) * 30n / 100n
    && m.outstanding + principal + fee <= m.collateralValue * BigInt(params[9]) / BPS
    && s.open.filter(i => i.debtor === member).length < params[16];
}

export function canLiquidate(member: SnapshotMember, nowSec: number, params: SnapshotParams) {
  return !member.lastSwap || nowSec >= member.lastSwap + Number(params[13]);
}

export function liquidationCap(member: SnapshotMember, params: SnapshotParams) {
  return min(member.seized, member.seizedAtDefault * BigInt(params[12]) / BPS);
}

export function minimumSwapOut(output: bigint, params: SnapshotParams) {
  return (output * (BPS - BigInt(params[14])) + BPS - 1n) / BPS;
}

const find = (s: Snapshot, address: string) =>
  s.members.find(member => member.address.toLowerCase() === address.toLowerCase());

/**
 * Mirrors the on-chain caps of 01 §6 for one candidate action, so a candidate that the
 * contract would reject is dropped before it can be chosen or submitted (03 §10). Returns
 * true when the contract would accept the call against the current snapshot. The generators
 * already emit only valid candidates; this is the independent final gate that §10 requires.
 */
export function passesContractCaps(action: Action, s: Snapshot): boolean {
  const { params } = s;
  switch (action.kind) {
    case 'credit_limit': {
      const member = find(s, action.member);
      if (!member) return false;
      if (action.limit > member.collateralValue * BigInt(params[1]) / BPS) return false; // AboveMaxLtv
      if (action.limit > member.creditLimit) { // increases are step-capped; decreases are always allowed
        const step = max(member.creditLimit * BigInt(params[3]) / BPS, params[4]);
        if (action.limit - member.creditLimit > step) return false; // StepTooLarge
      }
      return true;
    }
    case 'status': {
      const member = find(s, action.member);
      return !!member && (action.status === 1 || action.status === 2)
        && (member.status === 1 || member.status === 2); // only Active <-> AtRisk
    }
    case 'bridge_loan': {
      const member = find(s, action.member);
      if (!member || action.principal <= 0n) return false;
      if (action.principal > params[5] || action.principal > s.fund) return false; // maxBridgeLoan / fund
      if (BigInt(action.durationSec) > params[8] || action.durationSec <= 0) return false; // maxBridgeDuration
      const senior = s.open.filter(iou => iou.debtor === member.address && iou.senior)
        .reduce((sum, iou) => sum + iou.remaining, 0n);
      if (senior + action.principal > params[6]) return false; // maxBridgePerMember
      const fee = action.principal * BigInt(params[7]) / BPS;
      return member.outstanding + action.principal + fee <= member.collateralValue * BigInt(params[9]) / BPS; // BridgeAboveLtv
    }
    case 'declare_default': {
      const iou = s.ious.find(i => i.id === action.iouId);
      const member = find(s, action.member);
      return !!iou && !!member && iou.state === 1 && iou.remaining > 0n
        && s.nowSec > Number(iou.dueAt) + s.gracePeriod && (member.status === 1 || member.status === 2);
    }
    case 'liquidation': {
      const member = find(s, action.member);
      if (!member || member.status !== 3) return false; // must be InDefault
      if (action.lcolIn <= 0n || action.lcolIn > member.seized) return false;
      if (action.lcolIn > liquidationCap(member, params)) return false; // chunk guard (final small chunk via the min())
      if (!canLiquidate(member, s.nowSec, params)) return false; // cooldown
      if (s.reserves) {
        const [lcol, lusd] = s.reserves;
        if (action.minOut < minimumSwapOut(quoteOut(action.lcolIn, lcol, lusd), params)) return false; // slippage
      }
      return true;
    }
    case 'recovery': {
      const member = find(s, action.member);
      if (!member || member.status !== 3) return false;
      const claims = s.ious.filter(iou => iou.debtor === member.address && iou.state === 4)
        .reduce((sum, iou) => sum + iou.remaining, 0n);
      return member.seized === 0n || member.recoveryPot >= claims;
    }
    case 'write_off': {
      const iou = s.ious.find(i => i.id === action.iouId);
      const member = find(s, action.member);
      return !!iou && !!member && iou.state === 4 && iou.remaining > 0n && member.status === 4; // Exited
    }
  }
}

/**
 * Drops any actionable candidate the contract would reject (03 §10). Candidates without an
 * action (keep / wait / noop) always survive, so a decision can still resolve to "do nothing".
 */
export function filterCandidates(decision: Decision, snapshot: Snapshot): Decision {
  return { ...decision, candidates: decision.candidates.filter(c => !c.action || passesContractCaps(c.action, snapshot)) };
}
