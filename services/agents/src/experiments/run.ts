import { loadConfig } from '@netted/shared';
import { makeScenarios } from './scenarios.js';
import { runExperiments, saveExperiment } from './runner.js';

const config = loadConfig({ AGENTS_URL: 'http://agents.local', INTERNAL_SECRET: 'experiments' });
const phase = process.argv.includes('--tuning') ? 'tuning' : 'report';
const { S1, S2, S3, S4 } = makeScenarios(config);

// S1 compares the three economy modes; S2 only exists in Netted mode (04 section 6, control.ts).
const s1 = await runExperiments({ phase, scenarios: [S1], modes: ['cash', 'cash-sell', 'netted'], policies: ['fixed', 'ai'] });
const s2 = await runExperiments({ phase, scenarios: [S2, S3, S4], modes: ['netted'], policies: ['fixed', 'ai'] });
const merged = { ...s1, runs: [...s1.runs, ...s2.runs], summary: { ...s1.summary, ...s2.summary } };

const path = await saveExperiment(merged);
const mean = (scenario: string, key: string, metric: string) => merged.summary[scenario]?.[key]?.[metric]?.mean;
const show = (value: number | undefined) => value === undefined ? '  -  ' : value.toFixed(2).padStart(7);

console.log(`\nSeeds ${merged.seeds[0]}-${merged.seeds.at(-1)} (${phase}), sim backend, LLM off\n`);
console.log('S1 across modes       jobsDone  jobsMiss  cashLUSD  collatLCOL  minPriceBps  clearedLUSD  savings%');
for (const key of ['cash/fixed', 'cash-sell/fixed', 'netted/fixed', 'netted/ai']) {
  console.log(`  ${key.padEnd(18)}${show(mean('S1', key, 'jobsCompleted'))} ${show(mean('S1', key, 'jobsMissed'))} ${show(mean('S1', key, 'cashNeededLusd'))} ${show(mean('S1', key, 'collateralSoldLcol'))} ${show(mean('S1', key, 'minPoolPriceBps'))} ${show(mean('S1', key, 'clearedLusd'))} ${show(mean('S1', key, 'savingsPct'))}`);
}
console.log('\nS2 supplier choice (choseSage mean: 1=Sage, 0=Analyst)');
for (const key of ['netted/ai', 'netted/fixed']) {
  console.log(`  ${key.padEnd(18)}choseSage=${show(mean('S2', key, 'choseSage'))}  cashLUSD=${show(mean('S2', key, 'cashNeededLusd'))}  clearedLUSD=${show(mean('S2', key, 'clearedLusd'))}`);
}
console.log(`\nWrote ${path.pathname}\n`);
