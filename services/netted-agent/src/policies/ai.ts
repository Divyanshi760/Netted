import { cascade, runStress } from '@netted/graph';
import { memberFeatures } from '../features/member.js';
import type { Snapshot } from '../state/snapshot.js';
import { defaultCandidates, type Decision, type PolicyMemory } from './candidates.js';
import { planCredit } from './credit.js';
import { planBridges } from './bridge.js';

export function planAiTick(s: Snapshot, memory: PolicyMemory): Decision[] {
  const decisions: Decision[] = [];
  const { nowSec, params } = s;
  const stress = runStress(s.stress);
  const active = s.members.filter(m => m.status === 1 || m.status === 2);
  const { decision: bridge, covered } = planBridges(s, active, stress, memory);
  if (bridge) decisions.push(bridge);

  decisions.push(...defaultCandidates(s, 'ai', memory));

  for (const m of active) {
    const member = m.address;
    if (decisions.some(d => d.subject === member) || nowSec - (memory.lastCredit.get(member) ?? -Infinity) < 60) continue;
    const { ltv, defaulted, liquidity } = memberFeatures(s, m);
    const maintenance = params[2] / 10_000;
    const uncovered = stress.firstShortfall.has(member) && !covered.has(member);
    if (!memory.creditTick && !uncovered) continue;
    const risk = uncovered || ltv > maintenance * 0.8 || defaulted > 0n || m.status === 2 || s.drift5m < -0.1;
    const cascadeSize = risk || ltv > maintenance * 0.5 ? cascade(s.stress, member).members.length : 0;
    const decision = planCredit(s, m, { uncovered, cascadeSize });
    if (!decision) continue;
    if (uncovered && m.status === 1 && !decisions.some(d => d.subject === member)) {
      decisions.push({ kind: 'status', subject: member, inputs: {},
        candidates: [{ id: 'mark_at_risk', action: { kind: 'status', member, status: 2 },
          reason: 'Projected cash and available repayment sources cannot cover the next deadline.' }] });
    }
    decisions.push({ ...decision, inputs: { ...decision.inputs, liquidity } });
  }
  return decisions;
}
