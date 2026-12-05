import { COIN_TYPE, ENS_KEYS, ENS_SEPOLIA, createEnsFleetDirectory, createMemoryFleetDirectory, fleetCatalog, type Schedule, type Config } from '@netted/shared';
import { evaluateQuotes, quoteRequest } from '@netted/netted-agent/quotes';
import { createPublicClient, http, type Address } from 'viem';
import { sepolia } from 'viem/chains';
import { normalize } from 'viem/ens';
import { createSimOfficer, simProjection } from '../backends/sim/officer.js';
import { createSimulation, type EconomyMode } from '../backends/sim/createSimulation.js';
import { createTestnetBackend } from '../backends/testnet.js';
import type { AgentAccount, Token } from '../backends/types.js';
import { createEconomy } from './jobs.js';
import { units } from './catalog.js';

const baseSpot = 850_000n;
const simAsset = '0x0000000000000000000000000000000000000002' as Address;
export type Start = { mode: EconomyMode; policy: 'ai' | 'fixed'; seed: number };

function firstAmount(max: bigint, enough: (amount: bigint) => boolean) {
  if (max < 1n || !enough(max)) return;
  let low = 1n;
  let high = max;
  while (low < high) {
    const mid = (low + high) / 2n;
    if (enough(mid)) high = mid;
    else low = mid + 1n;
  }
  return low;
}

export function createRuntime(config: Config, location: 'sim' | 'testnet', start: Start, request?: typeof fetch) {
  const origin = config.AGENTS_URL.replace(/\/$/, '');
  if (location === 'testnet') {
    if (start.mode !== 'netted' || start.policy !== 'ai') throw new Error('Use sim for cash and fixed-policy comparisons');
    if (!config.SEPOLIA_RPC_URL) throw new Error('Set SEPOLIA_RPC_URL for live fleet discovery');
    const testnet = createTestnetBackend(config);
    const client = createPublicClient({ chain: sepolia, cacheTime: 0, transport: http(config.SEPOLIA_RPC_URL) });
    const directory = createEnsFleetDirectory({ client, parent: config.ENS_PARENT, cacheMs: 120_000 });
    const market = testnet.account('market');
    if (!market) throw new Error('Market account is missing');
    const economy = createEconomy({
      ...testnet, ...start, directory, origin, request, market: market.evm, reserve: config.CASH_RESERVE_LUSD, random: Math.random,
      async resolveBuyer(name) {
        const normalized = normalize(name);
        const suffix = `.${normalize(config.ENS_PARENT)}`;
        if (!normalized.endsWith(suffix) || normalized.slice(0, -suffix.length).includes('.')) return { address: null, status: null };
        const base = { name: normalized, universalResolverAddress: ENS_SEPOLIA.universalResolver };
        const [address, status] = await Promise.all([
          client.getEnsAddress({ ...base, coinType: BigInt(COIN_TYPE.hederaEvm) }),
          client.getEnsText({ ...base, key: ENS_KEYS.status }),
        ]);
        return { address, status };
      },
      async evaluate(body) {
        const response = await fetch(`${config.NETTED_AGENT_URL}/quotes/evaluate`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error(`Quote API unavailable (HTTP ${response.status})`);
        return response.json();
      },
    });
    return {
      location, economy, directory, backend: testnet.backend, step: () => economy.tick(),
      resetBalances: testnet.resetBalances,
      preflight: () => testnet.lowHbarAgents(config.MIN_AGENT_HBAR),
      priceReference: () => baseSpot,
      setPrice() { throw new Error('Price shocks are available in sim until the live arbitrage bot is wired'); },
    };
  }

  const { sim, agents, officer, random } = createSimulation(start.mode, start.seed);
  const directory = createMemoryFleetDirectory(fleetCatalog.map(({ label, capabilities }) => {
    const account = agents.get(label)!;
    return { label, name: `${label}.${config.ENS_PARENT}`, role: label, evm: account.evm, hederaAccount: account.accountId,
      capabilities: capabilities.split(','), x402Base: '', status: 'active', schemes: ['netted-iou'] };
  }));
  let reference = baseSpot;
  let lastTrade = 0;
  const arb = sim.createAgentAccount('arb').evm;
  sim.mint('LUSD', arb, units(1000));
  sim.mint('LCOL', arb, 3000n * 100_000_000n);
  const economy = createEconomy({
    ...start, backend: sim, directory, origin, request, contract: sim.address, asset: simAsset, simulated: true,
    account: (label) => (agents as ReadonlyMap<string, AgentAccount>).get(label), market: agents.get('market')!.evm, reserve: config.CASH_RESERVE_LUSD, random,
    production: async (seconds, signal) => { signal.throwIfAborted(); sim.clock.advance(seconds); },
    async resolveBuyer(name) {
      const label = name.split('.')[0];
      const entry = await directory.resolve(label);
      if (!entry || entry.name !== name) return { address: null, status: null };
      const current = sim.getMember(entry.evm).status;
      return { address: entry.evm, status: current === 'Active' ? 'active' : current === 'AtRisk' ? 'at_risk' : current === 'InDefault' ? 'in_default' : 'pruned' };
    },
    collateralForCash(target, maximum) {
      const buffered = (101n * target + 99n) / 100n;
      return firstAmount(maximum, (amount) => sim.pool.quote('LCOL', amount) >= buffered);
    },
    async evaluate(body) {
      const result = evaluateQuotes(quoteRequest.parse(body), simProjection(sim), {
        nowSec: sim.now(), roundEndSec: sim.roundWindow(sim.currentRoundId()).end, safetySec: sim.params.clearSafetySec,
        balance: sim.lusdBalance(body.buyer), availableCredit: sim.availableCredit(body.buyer), reserve: config.CASH_RESERVE_LUSD,
      });
      return { recommended: result.recommended, candidates: result.candidates.map(({ seller, price }) => ({ seller, price: price.toString() })) };
    },
  });

  const runOfficer = start.mode === 'netted' ? createSimOfficer(sim, officer.evm, agents.get('data')!.evm,
    config, start.policy, new Map(fleetCatalog.map(({ label }) => [agents.get(label)!.evm, label])), economy.emit) : undefined;
  async function step(schedule?: Schedule) {
    sim.clock.advance();
    const spot = sim.spot();
    const difference = spot > reference ? spot - reference : reference - spot;
    if (sim.now() >= lastTrade + 10 && difference * 200n > reference) {
      lastTrade = sim.now();
      const goal = (spot + reference) / 2n;
      const [lcol, lusd] = sim.pool.reserves();
      const token: Token = spot > reference ? 'LCOL' : 'LUSD';
      const enough = (amount: bigint) => {
        const out = sim.pool.quote(token, amount);
        if (!out) return false;
        return token === 'LCOL'
          ? (lusd - out) * 100_000_000n / (lcol + amount) <= goal
          : (lusd + amount) * 100_000_000n / (lcol - out) >= goal;
      };
      const maximum = sim.balance(token, arb);
      const amount = firstAmount(maximum, enough) ?? maximum;
      if (amount > 0n && sim.pool.quote(token, amount) > 0n) sim.swap(arb, token, amount, 0n);
    }
    await economy.tick();
    await runOfficer?.(schedule);
  }

  return {
    location, economy, directory, backend: sim, step,
    setDemoCash(label: 'render' | 'quant' | 'scout', amount: bigint) {
      const member = agents.get(label)!.evm;
      const cash = sim.lusdBalance(member);
      if (cash > amount) sim.transferLusd(member, sim.admin, cash - amount);
      if (cash < amount) sim.mint('LUSD', member, amount - cash);
    },
    resetBalances: async () => {},
    preflight: async (): Promise<{ label: string; accountId: string; hbar: number }[]> => [],
    priceReference: () => reference,
    setPrice: (pct?: number) => { reference = pct === undefined ? baseSpot : baseSpot * BigInt(100 + pct) / 100n; },
  };
}
