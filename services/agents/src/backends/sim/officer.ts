import { forecast, volatility, type Sample, type Schedule, type Config } from '@netted/shared';
import { projectSnapshot, type SnapshotParams } from '@netted/netted-agent/snapshot';
import { createTick, runTick } from '@netted/netted-agent/policy';
import { createSimAudit, createSimExecution } from '@netted/netted-agent/sim';
import type { Address } from 'viem';
import type { SimLoop } from './simLoop.js';

const status = { None: 0, Active: 1, AtRisk: 2, InDefault: 3, Exited: 4 };
const state = { None: 0, Open: 1, Settled: 2, Cleared: 3, Defaulted: 4, Cancelled: 5, WrittenOff: 6 };

export function simProjection(sim: SimLoop) {
  return {
    members: sim.getMembers().map(address => {
      const member = sim.getMember(address);
      return { ...member, address, status: status[member.status], joinedAt: BigInt(member.joinedAt) };
    }),
    ious: sim.getIOUs().map(iou => ({
      ...iou, state: state[iou.state], createdAt: BigInt(iou.createdAt),
      dueAt: BigInt(iou.dueAt), defaultedAt: BigInt(iou.defaultedAt),
    })),
  };
}

export function createSimOfficer(sim: SimLoop, address: Address, dataSeller: Address, config: Config,
  policy: 'ai' | 'fixed', labels: ReadonlyMap<Address, string>, publish: (type: string, data: object) => void) {
  const execution = createSimExecution(sim, address);
  const audit = createSimAudit(publish);
  const controller = createTick({ ...config, LLM_MODE: 'off' }, { audit, execution, simulated: true, publish });
  controller.setPolicy(policy);
  sim.mint('LUSD', address, 20_000_000n);
  const cache = new Map<Address, { at: number; events: { atSec: number; amount: bigint }[] }>();
  let next = 0;
  const prices: Sample[] = [];
  const saleHistory: { at: number; amount: bigint }[] = [];
  let pricePaidAt = -Infinity;
  return async (schedule?: Schedule) => {
    const nowSec = sim.now();
    if (nowSec < next) return;
    next = nowSec + 15;
    const p = sim.params;
    const params: SnapshotParams = [
      Number(p.baseLtvBps), Number(p.maxLtvBps), Number(p.maintenanceLtvBps), Number(p.maxStepUpBps),
      p.minStepUp, p.maxBridgeLoan, p.maxBridgePerMember, Number(p.bridgeFeeBps), BigInt(p.maxBridgeDuration),
      Number(p.bridgeLtvBps), p.solverRewardPerRound, p.minScoreForReward, Number(p.maxChunkBps),
      BigInt(p.liquidationCooldown), Number(p.maxSlippageBps), p.minIOUAmount, p.maxOpenPerDebtor, BigInt(p.clearSafetySec),
    ];
    const projection = simProjection(sim);
    const round = sim.currentRoundId();
    const spot = sim.spot();
    const [lcol, lusd] = sim.pool.reserves();
    prices.push({ t: nowSec, spot, lcol, lusd });
    while (prices[0].t < nowSec - 300) prices.shift();
    while (saleHistory.length && saleHistory[0].at <= nowSec - 3600) saleHistory.shift();
    const canBuy = (price: bigint) => saleHistory.reduce((sum, sale) => sum + sale.amount, price)
      <= config.DATA_BUDGET_PER_HOUR && sim.lusdBalance(address) >= price;
    function buy(path: string, price: bigint) {
      const tx = sim.transferLusd(address, dataSeller, price);
      saleHistory.push({ at: nowSec, amount: price });
      publish('data.sold', { buyer: address, endpoint: path, amount: price.toString(), transaction: tx.hash });
    }
    if (policy === 'ai' && !controller.isPaused() && nowSec >= pricePaidAt + 60 && canBuy(10_000n)) {
      buy('/v1/lcol/price', 10_000n);
      pricePaidAt = nowSec;
    }
    const snapshot = projectSnapshot({
      ...projection, members: projection.members.map(m => ({ ...m, cash: sim.lusdBalance(m.address),
        collateralValue: sim.collateralValue(m.address), seized: sim.seized(m.address), seizedAtDefault: sim.seizedAtDefault(m.address),
        recoveryPot: sim.recoveryPot(m.address), lastSwap: sim.lastLiquidationSwap(m.address),
      })),
      params, nowSec, fund: sim.defaultFund, reserves: sim.pool.reserves(), spot, round, vol5m: volatility(prices).std,
      drift5m: Number(spot) / Number(prices[0].spot) - 1, contract: sim.address, reserve: config.CASH_RESERVE_LUSD,
      grace: sim.gracePeriod, endSec: sim.roundWindow(round).end,
    });
    const forecasts = new Map<Address, { atSec: number; amount: bigint }[]>();
    if (schedule && policy === 'ai' && !controller.isPaused()) {
      for (const member of snapshot.members) {
        const label = labels.get(member.address);
        if (!label || member.outstanding <= member.cash) continue;
        const recent = cache.get(member.address);
        if (recent && recent.at + 60 > nowSec) { forecasts.set(member.address, recent.events); continue; }
        const price = 20_000n;
        if (!canBuy(price)) break;
        const result = forecast(schedule, label, config.ENS_PARENT, nowSec, {
          noise: config.FORECAST_NOISE_PCT / 100, miss: config.FORECAST_MISS_PROB,
        });
        const events = result.events.map(({ atSec, expected }) => ({ atSec, amount: BigInt(expected) }));
        buy(`/v1/forecast/${label}`, price);
        cache.set(member.address, { at: nowSec, events });
        forecasts.set(member.address, events);
      }
    }
    await runTick({ ...snapshot, stress: { ...snapshot.stress, external: forecasts } }, controller, new Set(forecasts.keys()));
  };
}
