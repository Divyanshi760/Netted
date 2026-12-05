import type { Config } from '@netted/shared';
import { Hono } from 'hono';
import type { Address } from 'viem';
import type { EconomyMode } from '../backends/sim/createSimulation.js';
import type { SimLoop } from '../backends/sim/simLoop.js';
import { registerControls } from '../economy/control.js';
import { computeMetrics } from './metrics.js';
import type { ExperimentScenario } from './runner.js';

const referenceSpot = 850_000n;
const maxSteps = 2_000;

/**
 * Drives a single scenario to completion through the real orchestrator (registerControls),
 * so the sim run exercises exactly the code path the testnet run does, then reports metrics.
 */
function driveScenario(id: 'S1' | 'S2' | 'S3' | 'S4', config: Config): ExperimentScenario {
  return {
    id,
    async run({ mode, policy, seed }) {
      const app = new Hono();
      const controls = registerControls(app, config, 'sim', { autoTick: false });
      const started = await app.request('/scenario/start', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, mode, policy, seed }),
      });
      if (started.status !== 202) throw new Error(`start ${id} ${mode}/${policy} seed ${seed}: ${started.status} ${await started.text()}`);

      const runtime = controls.runtime;
      const sim = runtime.backend as unknown as SimLoop;
      const members = (await runtime.directory.members()).map(({ label, role, evm }) => ({ label, role, evm: evm as Address }));
      const startLcol = new Map(members.map((member) => [member.evm.toLowerCase(), sim.balance('LCOL', member.evm)]));

      const events: { type: string; data: Record<string, unknown> }[] = [];
      let ended = false;
      const onEvent = (event: { type: string; data: Record<string, unknown> }) => {
        events.push({ type: event.type, data: event.data });
        if (event.type === 'scenario.ended') ended = true;
      };
      runtime.economy.events.on('event', onEvent);

      let minSpot = sim.spot();
      for (let i = 0; i < maxSteps && !ended; i++) {
        await controls.step();
        const spot = sim.spot();
        if (spot < minSpot) minSpot = spot;
      }
      controls.stop();
      await runtime.economy.stop();
      runtime.economy.events.off('event', onEvent);
      if (!ended) throw new Error(`${id} ${mode}/${policy} seed ${seed} did not finish within ${maxSteps} steps`);

      return computeMetrics({ mode, events, sim, members, startLcol, minSpot, referenceSpot });
    },
  };
}

export function makeScenarios(config: Config): Record<'S1' | 'S2' | 'S3' | 'S4', ExperimentScenario> {
  return { S1: driveScenario('S1', config), S2: driveScenario('S2', config), S3: driveScenario('S3', config), S4: driveScenario('S4', config) };
}

export type { EconomyMode };
