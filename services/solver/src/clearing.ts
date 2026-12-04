import { buildGraph, greedyLong, validateClearing, type IOURef, type ValidationIOU } from '@netted/graph';

export function computeClearing(ious: ValidationIOU[], nowSec: number, roundEndSec: number, safetySec: number, inDefault: Set<IOURef['debtor']>) {
  const eligible = ious.filter((iou) => iou.state === 'Open' && !iou.senior &&
    !inDefault.has(iou.debtor) && !inDefault.has(iou.creditor));
  const graph = buildGraph(eligible, nowSec, { roundEndSec, safetySec });
  const result = greedyLong(graph, new Map(eligible.map((iou) => [iou.id, iou])));
  if (result.score > 0n) {
    const validation = validateClearing(result.reductions, new Map(ious.map((iou) => [iou.id, iou])), roundEndSec, safetySec, inDefault);
    if (!validation.ok) throw new Error(`Invalid clearing: ${validation.error}`);
  }
  return result;
}
