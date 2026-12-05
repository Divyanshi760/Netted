import type { Address } from 'viem';
import type { EconomyMode } from '../backends/sim/createSimulation.js';
import type { SimLoop } from '../backends/sim/simLoop.js';
import { marketPrices, offer, units } from '../economy/catalog.js';
import type { ExperimentMetrics } from './runner.js';

type Observed = { type: string; data: Record<string, unknown> };
const lusd = (base: bigint) => Number(base) / 1e6;
const lcol = (base: bigint) => Number(base) / 1e8;
const num = (value: unknown) => typeof value === 'bigint' ? value : BigInt(value as string | number);

/**
 * Metric definitions follow 04 section 10.1. Contract flows (IOU issuance, clearing,
 * settlement, liquidation) come from the sim event log; agent-to-agent cash purchases,
 * collateral sales and market payments are plain token transfers, so cash moved is read
 * from the agent event stream and collateral sold from LCOL balance deltas.
 */
export function computeMetrics(opts: {
  mode: EconomyMode;
  events: readonly Observed[];
  sim: SimLoop;
  members: readonly { label: string; role: string; evm: Address }[];
  startLcol: ReadonlyMap<string, bigint>;
  minSpot: bigint;
  referenceSpot: bigint;
}): ExperimentMetrics {
  const { mode, events, sim, members, startLcol, minSpot, referenceSpot } = opts;
  const market = new Set(marketPrices.keys());
  const contract = sim.events;
  const sum = (name: string, field: string) =>
    contract.filter((event) => event.name === name).reduce((total, event) => total + num(event.args[field]), 0n);

  const grossDebt = sum('IOUIssued', 'amount');
  const cleared = sum('IOUReduced', 'amount');
  const settled = sum('IOUSettled', 'amount');
  const liquidated = sum('SwapExecuted', 'lcolIn');
  const defaults = new Set(contract.filter((event) => event.name === 'DefaultDeclared').map((event) => event.args.member as string)).size;

  // A top-level market order is counted by its market payment: `market.paid` fires once per delivered
  // market order and never for internal input purchases (unlike job.completed, where e.g. an internal
  // `charts` delivery shares a name with a market service). S1/S2 never hold revenue on the report.
  const jobsCompleted = events.filter((event) => event.type === 'market.paid').length;
  const jobsMissed = events.filter((event) => event.type === 'scenario.order_failed' && market.has(event.data.service as string)).length;

  // Which analysis supplier the report routed through: Sage closes the S2 loop, Analyst is cheapest.
  const analysis = events.find((event) => event.type === 'purchase.decided' && event.data.service === 'analysis');
  const choseSage = analysis ? (analysis.data.seller === 'sage' ? 1 : 0) : null;

  // Cash moved between agents, market payments excluded (04 section 10.1).
  const cashNeeded = mode === 'netted'
    ? settled
    : events
        .filter((event) => event.type === 'purchase.decided' && event.data.payment === 'cash')
        .reduce((total, event) => {
          const item = offer(event.data.seller as string, event.data.service as string);
          return total + (item ? units(item[0]) : 0n);
        }, 0n);

  // Collateral sold: liquidation swaps in Netted, agents selling their own LCOL in cash-sell.
  const collateralSold = mode === 'netted'
    ? liquidated
    : members.reduce((total, member) => {
        const before = startLcol.get(member.evm.toLowerCase()) ?? 0n;
        const after = sim.balance('LCOL', member.evm);
        return total + (before > after ? before - after : 0n);
      }, 0n);

  const metrics: ExperimentMetrics = {
    jobsCompleted,
    jobsMissed,
    defaults,
    cashNeededLusd: lusd(cashNeeded),
    collateralSoldLcol: lcol(collateralSold),
    minPoolPriceBps: Number((minSpot * 10_000n) / referenceSpot),
    choseSage,
  };
  if (mode === 'netted') {
    metrics.creditorLossLusd = lusd(sum('IOUWrittenOff', 'remaining') + sim.getIOUs()
      .filter(iou => iou.state === 'Defaulted').reduce((total, iou) => total + iou.remaining, 0n));
    metrics.cascadeSize = Math.max(0, defaults - 1);
    metrics.dataSpendLusd = lusd(events.filter(event => event.type === 'data.sold')
      .reduce((total, event) => total + num(event.data.amount), 0n));
    metrics.grossDebtLusd = lusd(grossDebt);
    metrics.clearedLusd = lusd(cleared);
    metrics.savingsPct = grossDebt > 0n ? Math.round((Number(cleared) / Number(grossDebt)) * 1000) / 10 : null;
  }
  return metrics;
}
