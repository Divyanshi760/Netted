import { randomUUID } from 'node:crypto';
import type { Candidate, Decision } from '../policies/candidates.js';
import { keccak256, stringToHex } from 'viem';

export function canonicalJson(value: unknown): string {
  // Serialize keys explicitly, including numeric-looking keys that JSON.stringify
  // would otherwise reorder as object indices.
  function encode(field: unknown): string | undefined {
    if (typeof field === 'bigint') return JSON.stringify(field.toString());
    if (Array.isArray(field)) return `[${field.map(item => encode(item) ?? 'null').join(',')}]`;
    if (field && typeof field === 'object') {
      const entries = Object.entries(field).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      return `{${entries.flatMap(([key, item]) => {
        const value = encode(item);
        return value === undefined ? [] : [`${JSON.stringify(key)}:${value}`];
      }).join(',')}}`;
    }
    return JSON.stringify(field);
  }
  return encode(value) ?? 'null';
}

export function prepareDecision<T extends { alternatives?: unknown; inputs: object; reason: string }>(original: T) {
  const decision = { ...original };
  const tooLarge = () => Buffer.byteLength(canonicalJson(decision)) >= 1_000;
  if (tooLarge()) delete decision.alternatives;
  if (tooLarge()) decision.inputs = Object.fromEntries(Object.entries(decision.inputs).slice(0, 4));
  const reason = [...decision.reason].slice(0, 160);
  while (tooLarge() && reason.length) {
    decision.reason = reason.join('');
    reason.pop();
  }
  if (tooLarge()) decision.reason = '';
  const body = canonicalJson(decision);
  if (Buffer.byteLength(body) >= 1_000) throw new Error('Decision cannot fit in a single HCS message');
  return { decision: JSON.parse(body) as object, reasonHash: keccak256(stringToHex(body)) };
}

export function buildDecision({ plan, selected, ts, policy, reason, llm, model, deterministic }: {
  plan: Decision; selected: Candidate; ts: number; policy: 'ai' | 'fixed'; reason: string; llm: string; model?: string;
  deterministic?: Candidate;
}) {
  const id = randomUUID();
  return { id, ...prepareDecision({
    v: 1, type: 'decision', id, ts, kind: plan.kind, policy, subject: plan.subject,
    inputs: plan.inputs, chosen: selected.action ?? { id: selected.id },
    alternatives: plan.candidates.filter(candidate => candidate !== selected).map(candidate => candidate.id),
    ...(deterministic && { comparison: { deterministic: deterministic.id, selected: selected.id } }),
    reason, llm, ...(model && { model }),
  }) };
}

export function buildExecution({ decisionId, reasonHash, status, tx, error }: {
  decisionId: string; reasonHash: string; status: string; tx?: string; error?: string;
}) {
  return { v: 1, type: 'exec', decisionId, reasonHash, status, tx: tx ?? null, ...(error && { error }) };
}
