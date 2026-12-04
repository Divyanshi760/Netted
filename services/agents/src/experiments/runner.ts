import { mkdir, writeFile } from 'node:fs/promises';
import { createSimulation, type EconomyMode } from '../backends/sim/createSimulation.js';

type Phase = 'tuning' | 'report';
type Policy = 'fixed' | 'ai';
export type ExperimentMetrics = Record<string, number | string | null>;

export interface ExperimentScenario {
  id: string;
  run(context: ReturnType<typeof createSimulation> & { policy: Policy }): ExperimentMetrics | Promise<ExperimentMetrics>;
}

interface Run {
  scenario: string;
  mode: EconomyMode;
  policy: Policy;
  seed: number;
  metrics: ExperimentMetrics;
}

const seedWindows = {
  tuning: Array.from({ length: 10 }, (_, i) => i + 1),
  report: Array.from({ length: 20 }, (_, i) => i + 11),
};
type Summary = Record<string, Record<string, Record<string, { mean: number; sd: number; n: number }>>>;

function summarize(runs: Run[]): Summary {
  const groups = new Map<string, Run[]>();
  for (const run of runs) {
    const key = JSON.stringify([run.scenario, `${run.mode}/${run.policy}`]);
    const group = groups.get(key) ?? [];
    group.push(run);
    groups.set(key, group);
  }
  const summary: Summary = Object.create(null);
  for (const group of groups.values()) {
    const [{ scenario, mode, policy }] = group;
    const metrics: Summary[string][string] = Object.create(null);
    const keys = new Set(group.flatMap(({ metrics }) => Object.keys(metrics)));
    for (const key of keys) {
      const values = group.map((run) => run.metrics[key]).filter((value) => value != null).map(Number);
      if (!values.length) continue;
      if (values.some((value) => !Number.isFinite(value))) throw new Error(`Invalid metric: ${key}`);
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
      const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, values.length - 1);
      metrics[key] = { mean, sd: Math.sqrt(variance), n: values.length };
    }
    summary[scenario] ??= Object.create(null);
    summary[scenario][`${mode}/${policy}`] = metrics;
  }
  return summary;
}

export async function runExperiments(options: {
  phase: Phase;
  scenarios: readonly ExperimentScenario[];
  modes: readonly EconomyMode[];
  policies: readonly Policy[];
}) {
  const { phase, scenarios, modes, policies } = options;
  if (!scenarios.length || !modes.length || !policies.length) throw new Error('Choose scenarios, modes, and policies');
  if (new Set(scenarios.map(({ id }) => id)).size !== scenarios.length) throw new Error('Duplicate scenario ID');
  const seeds = [...seedWindows[phase]];
  const runs: Run[] = [];
  for (const scenario of scenarios) {
    for (const mode of new Set(modes)) {
      for (const policy of mode === 'netted' ? new Set(policies) : ['fixed'] as const) {
        for (const seed of seeds) {
          const metrics = await scenario.run({ ...createSimulation(mode, seed), policy });
          runs.push({ scenario: scenario.id, mode, policy, seed, metrics: { ...metrics } });
        }
      }
    }
  }
  return { backend: 'sim' as const, llm: false, phase, seeds, runs, summary: summarize(runs) };
}

export async function saveExperiment(result: Awaited<ReturnType<typeof runExperiments>>) {
  const directory = new URL('../../../../data/experiments/', import.meta.url);
  await mkdir(directory, { recursive: true });
  const createdAt = new Date().toISOString();
  const path = new URL(`${createdAt.replaceAll(':', '-')}-${result.phase}.json`, directory);
  await writeFile(path, JSON.stringify({ createdAt, ...result }, null, 2) + '\n', { flag: 'wx' });
  return path;
}
