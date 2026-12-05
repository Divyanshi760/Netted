/**
 * HCS audit trail: read the topic from the Hedera mirror node, decode the base64 messages,
 * and recompute each decision's reasonHash in the browser to compare with the exec record.
 *
 * reasonHash recipe (services/netted-agent/src/hcs/log.ts): keccak256 of the exact UTF-8 bytes of
 * the canonical-JSON decision message. The mirror node returns those exact bytes as base64, so we
 * hash the decoded bytes directly — we never re-serialize (that could reorder keys and break parity).
 *
 * Pure decode/pair/hash functions here are unit-tested in hcs.test.ts.
 */
import { keccak256, type Hex } from 'viem';
import { config } from './config';
import { consensusToUnix } from './format';

export interface MirrorTopicMessage {
  consensus_timestamp: string;
  message: string; // base64
  sequence_number: number;
}

export interface DecisionBody {
  v: number;
  type: 'decision';
  id: string;
  ts: number;
  kind: string;
  policy: 'ai' | 'fixed';
  subject: string;
  inputs: Record<string, unknown>;
  chosen: unknown;
  alternatives?: string[];
  reason: string;
  llm: string;
  model?: string;
}

export interface ExecBody {
  v: number;
  type: 'exec';
  decisionId: string;
  reasonHash: string;
  status: string;
  tx: string | null;
  error?: string;
}

export interface ScenarioBody {
  v: number;
  type: 'scenario';
  id: string;
  phase: 'started' | 'ended';
  at: number;
  policy?: string;
}

export interface CorrectionBody {
  type: 'correction';
  corrects: { topic: string; sequence: number };
  correctAddress: string;
  correctLabel?: string;
  recordedAddress?: string;
  recordedLabel?: string;
}

export type ParsedMessage =
  | { kind: 'decision'; seq: number; at: number; bytes: Uint8Array; body: DecisionBody }
  | { kind: 'exec'; seq: number; at: number; bytes: Uint8Array; body: ExecBody }
  | { kind: 'correction'; seq: number; at: number; bytes: Uint8Array; body: CorrectionBody }
  | { kind: 'scenario'; seq: number; at: number; bytes: Uint8Array; body: ScenarioBody }
  | { kind: 'unknown'; seq: number; at: number; bytes: Uint8Array; body: unknown };

/** base64 -> bytes, works in browser and Node 20 (both have atob). */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** keccak256 of the raw decision bytes — this is the reasonHash. */
export function recomputeReasonHash(bytes: Uint8Array): Hex {
  return keccak256(bytes);
}

/** Decode one mirror-node message into a typed, tagged record. Ignores malformed JSON gracefully. */
export function parseMessage(m: MirrorTopicMessage): ParsedMessage {
  const bytes = base64ToBytes(m.message);
  const seq = m.sequence_number;
  const at = consensusToUnix(m.consensus_timestamp);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { kind: 'unknown', seq, at, bytes, body: null };
  }
  const type = (body as { type?: string })?.type;
  if (type === 'decision') return { kind: 'decision', seq, at, bytes, body: body as DecisionBody };
  if (type === 'exec') return { kind: 'exec', seq, at, bytes, body: body as ExecBody };
  if (type === 'correction') {
    const correction = body as Partial<CorrectionBody>;
    if (typeof correction.corrects?.sequence === 'number' && typeof correction.corrects.topic === 'string'
      && typeof correction.correctAddress === 'string') {
      return { kind: 'correction', seq, at, bytes, body: correction as CorrectionBody };
    }
  }
  if (type === 'scenario') return { kind: 'scenario', seq, at, bytes, body: body as ScenarioBody };
  return { kind: 'unknown', seq, at, bytes, body };
}

export interface DecisionRow {
  decision: Extract<ParsedMessage, { kind: 'decision' }>;
  exec?: Extract<ParsedMessage, { kind: 'exec' }>;
  /** keccak256 recomputed from the decision bytes, in-browser. */
  recomputedHash: Hex;
  correction?: Extract<ParsedMessage, { kind: 'correction' }>;
  /** true only when an exec exists AND its reasonHash equals the recomputed hash. */
  hashMatch: boolean;
}

/**
 * Pair each decision with its exec (by decision id == exec.decisionId) and verify the hash.
 * Returns rows newest-first.
 */
export function pairDecisions(parsed: ParsedMessage[]): DecisionRow[] {
  const execByDecision = new Map<string, Extract<ParsedMessage, { kind: 'exec' }>>();
  const corrections = new Map<number, Extract<ParsedMessage, { kind: 'correction' }>>();
  for (const p of parsed) {
    if (p.kind === 'exec') execByDecision.set(p.body.decisionId, p);
    if (p.kind === 'correction' && p.body.corrects.topic === config.hcsTopicId && p.seq > p.body.corrects.sequence) {
      const previous = corrections.get(p.body.corrects.sequence);
      if (!previous || p.seq > previous.seq) corrections.set(p.body.corrects.sequence, p);
    }
  }

  const rows: DecisionRow[] = [];
  for (const p of parsed) {
    if (p.kind !== 'decision') continue;
    const exec = execByDecision.get(p.body.id);
    const recomputedHash = recomputeReasonHash(p.bytes);
    const hashMatch = !!exec && exec.body.reasonHash.toLowerCase() === recomputedHash.toLowerCase();
    rows.push({ decision: p, exec, recomputedHash, hashMatch, correction: corrections.get(p.seq) });
  }
  return rows.sort((a, b) => b.decision.seq - a.decision.seq);
}

/** Fetch the latest topic messages from the mirror node (newest first). CORS: Access-Control-Allow-Origin *. */
export async function fetchTopicMessages(limit = 100): Promise<MirrorTopicMessage[]> {
  const url = `${config.hederaMirrorUrl}/api/v1/topics/${config.hcsTopicId}/messages?order=desc&limit=${limit}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`mirror node ${res.status}`);
  const data = (await res.json()) as { messages: MirrorTopicMessage[] };
  return data.messages ?? [];
}
