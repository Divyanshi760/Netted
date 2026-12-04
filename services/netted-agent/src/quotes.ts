import { bestClearing, buildGraph, newCashNeeded, type IOURef } from '@netted/graph';
import { formatUnits, maxUint256, type Address } from 'viem';
import { z } from 'zod';
import type { Projection } from './indexer.js';

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform((value) => value.toLowerCase() as Address);
const amount = z.string().regex(/^[1-9]\d{0,77}$/).transform(BigInt).refine((value) => value <= maxUint256);
export const quoteRequest = z.object({
  buyer: address,
  dueSeconds: z.number().int().positive().safe(),
  candidates: z.array(z.object({ seller: address, price: amount })).min(1),
}).refine(({ buyer, candidates }) => candidates.every(({ seller }) => seller !== buyer), 'Buyer cannot quote itself');

type Quote = z.output<typeof quoteRequest>;
const min = (a: bigint, b: bigint) => a < b ? a : b;
const max = (a: bigint, b: bigint) => a > b ? a : b;

export function evaluateQuotes(
  quote: Quote,
  state: Projection,
  {
    nowSec, roundEndSec, safetySec, balance, availableCredit, reserve = 1_000_000n, policy = 'ai',
  }: { nowSec: number; roundEndSec: number; safetySec: number; balance: bigint; availableCredit: bigint; reserve?: bigint; policy?: 'ai' | 'fixed' },
) {
  const { buyer, dueSeconds, candidates } = quote;
  const due = nowSec + dueSeconds;
  const defaults = new Set(state.members.filter((member) => member.status === 3).map((member) => member.address.toLowerCase()));
  const open = state.ious.filter((iou) => iou.state === 1);
  const dues = open.reduce((sum, iou) =>
    iou.debtor.toLowerCase() === buyer && Number(iou.dueAt) <= due ? sum + iou.remaining : sum, 0n);
  const freeCash = max(0n, balance - reserve - dues);
  const eligible: IOURef[] = open
    .filter((iou) => !iou.senior && !defaults.has(iou.debtor.toLowerCase()) && !defaults.has(iou.creditor.toLowerCase()))
    .map((iou) => ({
      ...iou, debtor: iou.debtor.toLowerCase() as Address, creditor: iou.creditor.toLowerCase() as Address,
      createdAt: Number(iou.createdAt), dueAt: Number(iou.dueAt),
    }));
  const graphOptions = { roundEndSec, safetySec };
  const current = buildGraph(eligible, nowSec, graphOptions);
  const existing = bestClearing(current, new Map(eligible.map((iou) => [iou.id, iou])));
  const reductions = new Map(existing.reductions.map(({ iouId, amount }) => [iouId, amount]));
  const remaining = buildGraph(eligible.map((iou) => ({ ...iou, remaining: iou.remaining - (reductions.get(iou.id) ?? 0n) })), nowSec, graphOptions);

  const evaluated = candidates.map(({ seller, price }) => {
    const { newCash, path } = due > roundEndSec + safetySec
      ? newCashNeeded(remaining, buyer, seller, price)
      : { newCash: price, path: undefined };
    const covered = min(newCash, freeCash);
    const uncovered = newCash - covered;
    const effectiveCost = policy === 'fixed' ? price : price + (covered * 100n + uncovered * 5_000n) / 10_000n;
    const amounts = { price, newCash, covered, uncovered, effectiveCost };
    return {
      seller, ...amounts, loopClosing: newCash < price, path: path ?? [], canAfford: price <= availableCredit,
      formatted: Object.fromEntries(Object.entries(amounts).map(([key, value]) => [key, formatUnits(value, 6)])),
    };
  });
  evaluated.sort((a, b) => a.effectiveCost < b.effectiveCost ? -1 : a.effectiveCost > b.effectiveCost ? 1 : 0);
  const affordable = evaluated.filter(({ canAfford }) => canAfford);
  const recommended = affordable[0]?.seller ?? null;
  const cheapest = affordable.reduce<typeof evaluated[number] | undefined>(
    (best, candidate) => !best || candidate.price < best.price ? candidate : best, undefined,
  )?.seller ?? null;
  return { recommended, cheapest, candidates: evaluated };
}
