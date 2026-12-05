/**
 * Live network stats derived entirely from Hedera mirror-node contract logs — no hard-coded numbers.
 * `deriveStats` is a pure function (unit-tested in stats.test.ts); `useChainStats` polls it.
 */
'use client';
import { usePolling, type Async } from './usePolling';
import { fetchContractLogsPaged, decodeLogs, type NettedEvent } from './netted';
import { config } from './config';

export interface ChainStats {
  /** Σ of ClearingApplied.score — total debt cancelled by loops, in LUSD base units. */
  debtClearedLusd: bigint;
  cashSettledLusd: bigint;
  /** Number of finalized clearing rounds (ClearingApplied). */
  clearingRounds: number;
  /** IOUs ever issued (IOUIssued count). */
  iousIssued: number;
  /** Officer/AI actions with an HCS-logged decision behind them. */
  officerActions: number;
  /** Current members: MemberJoined − MemberExited. */
  members: number;
  /** Unix seconds of the most recent event, or null if no logs. */
  lastEventAt: number | null;
}

const OFFICER_EVENTS = new Set([
  'CreditLimitSet', 'BridgeLoanIssued', 'DefaultDeclared',
  'SwapExecuted', 'RecoveryDistributed', 'StatusChanged',
]);

/** Fold the decoded event stream into the headline counters. Order-independent. */
export function deriveStats(events: NettedEvent[]): ChainStats {
  let debtClearedLusd = 0n;
  let cashSettledLusd = 0n;
  let clearingRounds = 0;
  let iousIssued = 0;
  let officerActions = 0;
  let joined = 0;
  let exited = 0;
  let lastEventAt: number | null = null;

  for (const ev of events) {
    if (lastEventAt === null || ev.at > lastEventAt) lastEventAt = ev.at;
    switch (ev.eventName) {
      case 'ClearingApplied':
        clearingRounds += 1;
        debtClearedLusd += (ev.args.score as bigint) ?? 0n;
        break;
      case 'IOUSettled':
        cashSettledLusd += (ev.args.amount as bigint) ?? 0n;
        break;
      case 'IOUIssued':
        iousIssued += 1;
        break;
      case 'MemberJoined':
        joined += 1;
        break;
      case 'MemberExited':
        exited += 1;
        break;
      default:
        if (OFFICER_EVENTS.has(ev.eventName)) officerActions += 1;
    }
  }

  return {
    debtClearedLusd,
    cashSettledLusd,
    clearingRounds,
    iousIssued,
    officerActions,
    members: Math.max(0, joined - exited),
    lastEventAt,
  };
}

async function loadStats(): Promise<ChainStats> {
  // Walk deep enough to cover the full contract history (the economy is small on testnet).
  const logs = await fetchContractLogsPaged(12, 100);
  return deriveStats(decodeLogs(logs));
}

export function useChainStats(): Async<ChainStats> & { refresh: () => void } {
  return usePolling<ChainStats>(loadStats, config.pollMs);
}
