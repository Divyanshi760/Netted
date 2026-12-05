import type { Config, Address } from '@netted/shared';
import { runStress } from '@netted/graph';
import type { Snapshot } from '../state/snapshot.js';
import { planAiTick } from './ai.js';
import { planFixedTick } from './fixed.js';
import type { Candidate, Decision, PolicyMemory } from './candidates.js';
import { boundedCreditRaise, filterCandidates } from './guardrails.js';
import { BPS } from '../config.js';
import { createLlm } from '../llm/client.js';
import { buildDecision, buildExecution } from '../hcs/log.js';
import { ExecutionError, type ExecutionAdapter, type HcsAdapter } from '../exec/adapter.js';
import type { createDataClient } from '../data/dataAgentClient.js';

export type { HcsAdapter, HcsAdapter as AuditAdapter } from '../exec/adapter.js';

export function planTick(snapshot: Snapshot, policy: 'fixed' | 'ai', memory: PolicyMemory) {
  return policy === 'fixed' ? planFixedTick(snapshot) : planAiTick(snapshot, memory);
}

export function createTick(config: Config, deps: {
  audit?: HcsAdapter;
  simulated?: boolean;
  data?: ReturnType<typeof createDataClient>;
  execution?: ExecutionAdapter;
  publish: (event: string, value: object) => void;
  modelProof?: {
    subject: Address;
    observe: (comparison: { candidates: Candidate[]; selected: Candidate; reason: string; llm: string; model?: string }) => void;
  };
}) {
  const llm = createLlm({ provider: config.LLM_PROVIDER, model: config.LLM_MODEL, key: config.LLM_API_KEY });
  const history: object[] = [];
  const lastCredit = new Map<Address, number>();
  const waits = new Map<Address, number>();
  const lastSaleSpot = new Map<Address, bigint>();
  const loans: { at: number; principal: bigint }[] = [];
  const vols: { at: number; value: number }[] = [];
  let paused = false;
  let policy: 'fixed' | 'ai' = 'ai';
  let ticks = 0;
  let lastTick: number | undefined;
  let running = false;
  let creditRequested = false;
  let unconfirmed = false;
  const isPaused = () => config.AGENT_PAUSED || paused || unconfirmed || !deps.execution || !deps.audit;
  const remember = (value: object) => { history.unshift(value); if (history.length > 250) history.pop(); };

  async function run(snapshot: Snapshot, knownForecasts: ReadonlySet<Address> = new Set(), reset = false) {
    if (running) return false;
    running = true;
    try {
      const tickPolicy = policy;
      const purchasedForecasts = new Set(knownForecasts);
      if (tickPolicy === 'ai' && !reset && deps.data && !isPaused()) {
        const external = new Map(snapshot.stress.external);
        const shortfalls = runStress(snapshot.stress).firstShortfall;
        if (shortfalls.size) {
          const members = await deps.data.members().catch(() => []);
          for (const address of shortfalls.keys()) {
            if (isPaused()) break;
            const entry = members.find(member => member.evm.toLowerCase() === address.toLowerCase());
            if (!entry) continue;
            try {
              external.set(address, await deps.data.forecast(entry.label, () => !isPaused() && policy === tickPolicy));
              purchasedForecasts.add(address);
            } catch { /* retain free inputs */ }
          }
        }
        const price = isPaused() ? undefined : await deps.data.price(() => !isPaused() && policy === tickPolicy).catch(() => undefined);
        snapshot = { ...snapshot, ...price, stress: { ...snapshot.stress, external } };
      }
      if (!deps.simulated && snapshot.nowSec + 60 < Date.now() / 1000) return;
      while (loans.length && loans[0].at <= snapshot.nowSec - 3600) loans.shift();
      while (vols.length && vols[0].at <= snapshot.nowSec - 3600) vols.shift();
      const sorted = vols.map(sample => sample.value).sort((a, b) => a - b);
      vols.push({ at: snapshot.nowSec, value: snapshot.vol5m });
      const creditTick = ticks++ % 4 === 0 || creditRequested;
      creditRequested = false;
      const plans: Decision[] = reset ? snapshot.members.flatMap(member => {
        if (member.status !== 1 && member.status !== 2) return [];
        const base = member.collateralValue * BigInt(snapshot.params[0]) / BPS;
        const limit = base <= member.creditLimit ? base : boundedCreditRaise(member, base, snapshot.params);
        if (limit === member.creditLimit) return [];
        return [{ kind: 'credit_limit', subject: member.address, inputs: { base, old: member.creditLimit },
          candidates: [{ id: 'reset', action: { kind: 'credit_limit', member: member.address, limit },
            reason: 'Scenario reset toward the base credit limit.' }] }];
      }) : planTick(snapshot, tickPolicy, {
        lastCredit, loans, waits, lastSaleSpot, medianVol: sorted[Math.floor(sorted.length / 2)] ?? Infinity,
        creditTick, purchasedForecasts,
      });
      let bridgeIssued = false;
      for (const rawPlan of plans) {
        const proof = deps.modelProof;
        if (proof && (rawPlan.kind !== 'liquidation' || rawPlan.subject.toLowerCase() !== proof.subject.toLowerCase())) continue;
        if (rawPlan.kind === 'bridge_loan' && bridgeIssued) continue;
        if (bridgeIssued && rawPlan.kind === 'credit_limit') continue; // reassess the changed payment graph on the next tick
        // Final on-chain-cap gate (03 §10): drop any candidate the contract would reject before it is chosen or sent.
        const plan = filterCandidates(rawPlan, snapshot);
        if (!plan.candidates.length) continue;
        const deterministic = plan.candidates[0];
        const baseline = deterministic.action;
        const eligibleForProof = baseline?.kind === 'liquidation'
          && plan.candidates.some(({ action }) => action?.kind === 'liquidation' && action.lcolIn !== baseline.lcolIn);
        let selected = deterministic;
        let reason = selected.reason;
        let llmState = 'none';
        let model: string | undefined;
        const mode = config.LLM_MODE;
        if (!reset && tickPolicy === 'ai' && !isPaused() && (!proof || eligibleForProof)
          && (mode === 'always' || (mode === 'close' && plan.close))) {
          try {
            const choice = await llm({ decision: plan.kind, member: plan.subject, features: plan.inputs,
              market: { spot: snapshot.spot, vol5m: snapshot.vol5m }, candidates: plan.candidates });
            const match = plan.candidates.find(candidate => candidate.id === choice.candidateId);
            if (!match) throw new Error('Unknown candidate');
            selected = match;
            reason = choice.reason;
            model = choice.model;
            llmState = 'ok';
          } catch { llmState = 'fallback'; }
        }
        if (proof) {
          proof.observe({ candidates: plan.candidates, selected, reason, llm: llmState, model });
          if (!eligibleForProof || llmState !== 'ok' || selected.action?.kind !== 'liquidation'
            || selected.action.lcolIn === baseline.lcolIn) continue;
        }
        if (!selected.action && plan.kind !== 'liquidation') continue;
        const { id, decision, reasonHash } = buildDecision({
          plan, selected, ts: snapshot.nowSec, policy: tickPolicy, reason, llm: llmState, model,
          ...(proof ? { deterministic } : {}),
        });
        const record: Record<string, unknown> = { ...decision, reasonHash };
        remember(record);
        deps.publish('decision.made', { ...decision, reasonHash });
        // Paused (or no audit configured) => log NOTHING to HCS and execute nothing: a paused demo
        // run must leave no noise on the immutable audit trail. The publish/remember above is
        // in-memory only (SSE + /decisions), not the audit log.
        if (!deps.audit || isPaused()) continue;
        let confirmed: Promise<boolean>;
        try {
          const receipt = await deps.audit.submit(decision);
          confirmed = receipt().then(result => {
            record.hcs = result;
            deps.publish('hcs.logged', { ...result, decisionId: id });
            return true;
          }).catch(() => {
            console.error('HCS decision receipt unavailable', id);
            return false;
          });
        } catch {
          console.error('HCS decision submission failed', id);
          continue;
        }
        if (proof && !await confirmed) continue;
        let status = 'skipped';
        let tx: string | undefined;
        let error: string | undefined;
        if (selected.action && deps.execution && !isPaused() && policy === tickPolicy) {
          try {
            tx = await deps.execution.execute(selected.action, reasonHash, () => !isPaused() && policy === tickPolicy);
            status = 'ok';
            if (selected.action.kind === 'bridge_loan') {
              bridgeIssued = true;
              loans.push({ at: snapshot.nowSec, principal: selected.action.principal });
            }
            if (selected.action.kind === 'credit_limit') lastCredit.set(plan.subject, snapshot.nowSec);
            if (selected.action.kind === 'liquidation') {
              waits.delete(plan.subject);
              lastSaleSpot.set(plan.subject, snapshot.spot);
              // The swap changes pool reserves. Price the next swap from a fresh snapshot.
            }
          } catch (cause) {
            error = cause instanceof Error ? cause.message.slice(0, 170) : 'Execution failed';
            tx = cause instanceof ExecutionError ? cause.tx : undefined;
            status = error === 'Agent paused' ? 'skipped' : error === 'Receipt unavailable' ? 'unconfirmed' : error === 'Transaction submission failed' ? 'submission_failed' : 'reverted';
            if (status === 'unconfirmed' || status === 'submission_failed') unconfirmed = true;
          }
        } else if (!selected.action && !isPaused()) {
          waits.set(plan.subject, (waits.get(plan.subject) ?? 0) + 1);
        }
        const outcome = buildExecution({ decisionId: id, reasonHash, status, tx, error });
        record.exec = outcome;
        await confirmed;
        await deps.audit(outcome).then(result => {
          record.exec = { ...outcome, hcs: result };
          deps.publish('hcs.logged', { ...result, decisionId: id });
        })
          .catch(() => console.error('HCS execution receipt unavailable', id));
        deps.publish('decision.executed', outcome);
        if (selected.action?.kind === 'liquidation' && status === 'ok') break;
      }
      lastTick = Date.now();
      return true;
    } finally { running = false; }
  }

  return { run, history, isPaused, llmStats: llm.stats, requestCredit() { creditRequested = true; }, setPaused(value: boolean) { paused = value; if (!value) unconfirmed = false; },
    setPolicy(value: typeof policy) { policy = value; }, get policy() { return policy; }, get lastTick() { return lastTick; } };
}

export function runTick(snapshot: Snapshot, controller: ReturnType<typeof createTick>,
  knownForecasts?: ReadonlySet<Address>, reset = false) {
  return controller.run(snapshot, knownForecasts, reset);
}
