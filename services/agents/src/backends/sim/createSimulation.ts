import { customerAndData, fleetCatalog } from '@netted/shared';
import { seededRandom } from './simClock.js';
import { LIQUIDATOR_ROLE, OFFICER_ROLE, SimLoop } from './simLoop.js';

export type EconomyMode = 'cash' | 'cash-sell' | 'netted';
const lusd = (value: number) => BigInt(value) * 1_000_000n;
const lcol = (value: number) => BigInt(value) * 100_000_000n;

export function createSimulation(mode: EconomyMode, seed: number) {
  const sim = new SimLoop({ seed });
  const random = seededRandom(seed);
  const agents = new Map([...fleetCatalog, ...customerAndData].map(({ label }) => [label, sim.createAgentAccount(label)]));
  for (const entry of [...fleetCatalog, ...customerAndData]) {
    const address = agents.get(entry.label)!.evm;
    sim.mint('LUSD', address, lusd(entry.cash));
    if (!('deposit' in entry)) continue;
    if (mode !== 'cash') sim.mint('LCOL', address, lcol(entry.deposit));
    if (mode === 'netted') {
      sim.approve('LCOL', address, lcol(entry.deposit));
      sim.approve('LUSD', address, lusd(1000));
      sim.join(address, lcol(entry.deposit));
    }
  }

  const officer = sim.createAgentAccount('netted-agent');
  if (mode === 'netted') {
    sim.grantRole(sim.admin, OFFICER_ROLE, officer.evm);
    sim.grantRole(sim.admin, LIQUIDATOR_ROLE, officer.evm);
    sim.mint('LUSD', sim.admin, lusd(300));
    sim.approve('LUSD', sim.admin, lusd(300));
    sim.seedDefaultFund(sim.admin, lusd(200));
    sim.fundRewardPool(sim.admin, lusd(100));
  }

  return { sim, agents, officer, random, mode, seed };
}
