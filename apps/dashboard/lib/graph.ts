/**
 * Reconstruct the current open-IOU graph from the contract's event history.
 * Pure — unit-tested in graph.test.ts. Each IOU's live remaining is tracked from its events
 * (issue sets it, reduce/settle/cancel carry the new `remaining`, write-off zeroes it);
 * a declared default turns the debtor's open edges into "claims".
 */
import type { NettedEvent } from './netted';

export interface GraphEdge {
  source: string; // debtor address (lowercased)
  target: string; // creditor address (lowercased)
  amount: bigint; // summed remaining, LUSD base units
  claim: boolean; // debtor in default -> dashed claim
}

export interface GraphModel {
  nodes: string[]; // addresses with at least one open edge
  edges: GraphEdge[];
  totalOpen: bigint;
}

const lc = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : '');
const big = (v: unknown) => (v === undefined || v === null ? 0n : BigInt(v as bigint));

export function buildGraph(events: NettedEvent[]): GraphModel {
  const chronological = [...events].sort(
    (a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex,
  );

  const ious = new Map<string, { debtor: string; creditor: string; remaining: bigint }>();
  const defaulted = new Set<string>();

  for (const e of chronological) {
    const a = e.args;
    const id = String(a.id ?? '');
    switch (e.eventName) {
      case 'IOUIssued':
        ious.set(id, { debtor: lc(a.debtor), creditor: lc(a.creditor), remaining: big(a.amount) });
        break;
      case 'IOUReduced':
      case 'IOUSettled':
      case 'IOUCancelled': {
        const r = ious.get(id);
        if (r) r.remaining = big(a.remaining);
        break;
      }
      case 'IOUWrittenOff': {
        const r = ious.get(id);
        if (r) r.remaining = 0n;
        break;
      }
      case 'DefaultDeclared':
        defaulted.add(lc(a.member));
        break;
    }
  }

  return buildObligationGraph([...ious.values()].map(iou => ({ ...iou, claim: defaulted.has(iou.debtor) })));
}

export function buildObligationGraph(ious: readonly { debtor: string; creditor: string; remaining: bigint; claim: boolean }[]): GraphModel {
  const edgeMap = new Map<string, GraphEdge>();
  const nodes = new Set<string>();
  let totalOpen = 0n;

  for (const { debtor, creditor, remaining, claim } of ious) {
    if (remaining <= 0n || !debtor || !creditor) continue;
    nodes.add(debtor);
    nodes.add(creditor);
    totalOpen += remaining;
    const key = `${debtor}->${creditor}`;
    const existing = edgeMap.get(key);
    if (existing) {
      existing.amount += remaining;
      existing.claim = existing.claim || claim;
    } else {
      edgeMap.set(key, { source: debtor, target: creditor, amount: remaining, claim });
    }
  }

  return { nodes: [...nodes], edges: [...edgeMap.values()], totalOpen };
}
