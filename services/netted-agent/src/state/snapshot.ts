import { bestClearing, buildGraph, type StressInput } from '@netted/graph';
import { nettedAbi } from '@netted/shared/abis/Netted';
import { erc20Abi, type Address, type PublicClient } from 'viem';
import type { Projection } from '../indexer.js';
import type { SnapshotParams } from '../config.js';
import { createMarketHistory, type createPoolReader } from '../features/market.js';

export function createSnapshotReader(client: PublicClient, contract: Address, asset: Address,
  reserve: bigint, readPool?: ReturnType<typeof createPoolReader>) {
  const sampleMarket = createMarketHistory();
  return async (projection: Projection & { defaultedVolume?: ReadonlyMap<string, bigint> }) => {
    const block = await client.getBlock();
    const nowSec = Number(block.timestamp);
    const read = { abi: nettedAbi, address: contract, blockNumber: block.number } as const;
    const [params, spot, fund, grace, round, reserves, members] = await Promise.all([
      client.readContract({ ...read, functionName: 'params' }),
      client.readContract({ ...read, functionName: 'collateralPrice' }),
      client.readContract({ ...read, functionName: 'defaultFund' }),
      client.readContract({ ...read, functionName: 'gracePeriod' }),
      client.readContract({ ...read, functionName: 'currentRoundId' }),
      readPool?.(block.number),
      Promise.all(projection.members.map(async member => {
        const args = [member.address] as const;
        const [cash, collateralValue, seized, seizedAtDefault, recoveryPot, lastSwap] = await Promise.all([
          client.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args, blockNumber: block.number }),
          client.readContract({ ...read, functionName: 'collateralValue', args }),
          member.status === 3 ? client.readContract({ ...read, functionName: 'seized', args }) : 0n,
          member.status === 3 ? client.readContract({ ...read, functionName: 'seizedAtDefault', args }) : 0n,
          member.status === 3 ? client.readContract({ ...read, functionName: 'recoveryPot', args }) : 0n,
          member.status === 3 ? client.readContract({ ...read, functionName: 'lastLiquidationSwap', args }) : 0n,
        ]);
        return { ...member, cash, collateralValue, seized, seizedAtDefault, recoveryPot, lastSwap: Number(lastSwap) };
      })),
    ]);
    const [, end] = await client.readContract({ ...read, functionName: 'roundWindow', args: [round] });
    const { vol5m, drift5m } = sampleMarket(nowSec, spot);
    return projectSnapshot({ members, ious: projection.ious, params, nowSec, fund, reserves, spot, vol5m, drift5m, round,
      contract, reserve, grace: Number(grace), endSec: Number(end), defaultedVolume: projection.defaultedVolume });
  };
}

export type SnapshotMember = Projection['members'][number] & {
  cash: bigint; collateralValue: bigint; seized: bigint; seizedAtDefault: bigint; recoveryPot: bigint; lastSwap: number;
};
export type { SnapshotParams } from '../config.js';

export function projectSnapshot(input: {
  members: SnapshotMember[]; ious: Projection['ious']; params: SnapshotParams; nowSec: number; fund: bigint;
  reserves?: readonly [bigint, bigint]; spot: bigint; vol5m: number; drift5m: number; round: bigint;
  contract: Address; reserve: bigint; grace: number; endSec: number; defaultedVolume?: ReadonlyMap<string, bigint>;
}) {
  const { members, ious, params, nowSec, fund, reserves, spot, vol5m, drift5m, round, contract, reserve, grace, endSec } = input;
  const open = ious.filter(iou => iou.state === 1)
    .map(iou => ({ ...iou, createdAt: Number(iou.createdAt), dueAt: Number(iou.dueAt) }));
  const graph = buildGraph(open.filter(iou => !iou.senior), nowSec, { roundEndSec: endSec, safetySec: Number(params[17]) });
  const clearing = bestClearing(graph, new Map(open.map(iou => [iou.id, iou])));
  const reduced = new Map(clearing.reductions.map(iou => [iou.iouId, iou.amount]));
  const stress: StressInput = {
    nowSec, gracePeriod: Number(grace), defaultFundAddress: contract, bridgeFeeBps: BigInt(params[7]),
    members: new Map(members.filter(m => m.status === 1 || m.status === 2).map(m => [
      m.address, { liquid: m.cash > reserve ? m.cash - reserve : 0n, collateralValue: m.collateralValue },
    ])),
    ious: open.map(iou => ({ ...iou, remaining: iou.remaining - (reduced.get(iou.id) ?? 0n) })).filter(iou => iou.remaining > 0n),
    external: new Map(),
  };
  return { members, open, ious, stress, params, nowSec, gracePeriod: grace, fund, reserves, spot, vol5m, drift5m, reduced, round, defaultedVolume: input.defaultedVolume ?? new Map<string, bigint>() };
}
export type Snapshot = ReturnType<typeof projectSnapshot>;
