/**
 * ENS bootstrap on Sepolia, signed by SEPOLIA_OWNER_KEY.
 * Reuses the existing subregistry and deploys only missing resolvers.
 *
 *   node --import tsx scripts/setup-ens.ts --dry-run   # predict + estimate, send nothing
 *   node --import tsx scripts/setup-ens.ts             # execute
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, encodeFunctionData, formatEther, formatUnits, http, type Address, type Hex,
} from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import {
  ENS_SEPOLIA, REGISTRY_ABI, RESOLVER_ABI, VERIFIABLE_FACTORY_ABI, REGISTRY_ROLE,
  RESOLVER_ROLE, RESOLVER_ADMIN_BITMAP, SUBNAME_ROLE_BITMAP, RESOLVER_SALT_TAG,
  ENS_KEYS, AGENT_DYNAMIC_KEYS, COIN_TYPE, perNameSalt, dnsEncode, labelhash,
} from '../packages/shared/src/ens.ts';
import { nettedAbi } from '../packages/shared/abis/Netted.ts';
import { readRootEnv } from './env.js';
import { customerAndData, members as MEMBERS } from '../packages/shared/src/fleet-catalog.ts';
import { buildAgentContext, type AgentSell } from '../packages/shared/src/agent-records.ts';
import { services as catalogServices, units } from '../services/agents/src/economy/catalog.ts';
import { price as dataPrice } from '../services/data-agent/src/pricing.ts';

const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const PARENT_EXPIRY = BigInt('0x6cf2ed40'); // netted.eth expiry (from its registration log)
const dryRun = process.argv.includes('--dry-run');
const urls = process.argv.includes('--urls'); // ENSIP-26 URL/agent records only (spec 07 section 10)
// Phase 1 writes only records that do NOT embed the tunnel host (PUBLIC_EDGE_URL): url,
// agent-endpoint[web], agent-endpoint[a2a] (Vercel card URLs) and the non-data agent-context.
// netted.x402Endpoint and the data agent-context are phase 2, once the stable (Render) URL exists.
const phase1 = process.argv.includes('--phase1');
const STATUS = ['none', 'active', 'at_risk', 'in_default', 'pruned'];
const lusd = (v: bigint) => formatUnits(v, 6); // LUSD decimal format (relay-owned records)
const lcol = (v: bigint) => formatUnits(v, 8); // LCOL decimal format

const env = readRootEnv();
const PARENT = env.ENS_PARENT ?? 'netted.eth';
const parentLabel = PARENT.split('.')[0];
const netted = env.NETTED_CONTRACT! as Address;
const lusdEvm = env.LUSD_EVM! as Address;
const agents = JSON.parse(readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8')) as Record<string, { accountId: string; evm: Address }>;

const owner = privateKeyToAccount(`0x${env.SEPOLIA_OWNER_KEY!.replace(/^0x/i, '')}` as Hex);
const agentAddr = env.NETTED_AGENT_ADDRESS! as Address;
const sep = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const ownerW = createWalletClient({ account: owner, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const hedera = createPublicClient({ transport: http(env.HEDERA_RPC_URL || 'https://testnet.hashio.io/api') });

const FACTORY = ENS_SEPOLIA.verifiableFactory as Address;
const RESOLVER_IMPL = ENS_SEPOLIA.permissionedResolverImpl as Address;
const ETH_REGISTRY = ENS_SEPOLIA.ethRegistry as Address;

const SERVICES = [
  ...customerAndData,
  { account: 'netted-agent', label: 'netted-agent', capabilities: 'quotes' },
  { account: 'solver-a', label: 'solver-a', capabilities: '' },
  { account: 'solver-b', label: 'solver-b', capabilities: '' },
];

const setText = (args: [Hex, string, string]) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args });
const setAddress = (args: [Hex, bigint, Address]) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setAddress', args });
const settlement = `eip155:296/erc20:${lusdEvm}`;
const contractRec = `eip155:296:${netted}`;

// Public URLs for the --urls records. From env, never hard-coded (rule). DASH is the stable
// Vercel dashboard; EDGE is the public tunnel the edge-proxy fronts (ngrok dev host).
const DASH = (env.DASHBOARD_URL ?? '').replace(/\/$/, '');
const EDGE = (env.PUBLIC_EDGE_URL ?? '').replace(/\/$/, '');
const cardUrl = (label: string) => `${DASH}/agents/${label}/agent-card.json`;

async function wait(hash: Hex, label: string) {
  const r = await sep.waitForTransactionReceipt({ hash });
  console.log(`   ${label}: ${r.status} (gas ${r.gasUsed})  ${hash}`);
  if (r.status !== 'success') throw new Error(`${label} reverted`);
  return r;
}
async function ownerBalance() { return sep.getBalance({ address: owner.address }); }

const plan = { deploys: [] as string[], registers: [] as string[], grants: [] as string[], writes: [] as string[] };
const setupRecord: Record<string, unknown> = { parent: PARENT, names: {} as Record<string, unknown> };

async function hasCode(addr: Address) {
  const c = await sep.getCode({ address: addr });
  return !!c && c !== '0x';
}
async function agentCanSet(resolver: Address, fullName: string, key: string) {
  if (!(await hasCode(resolver))) return false; // a call to an empty address doesn't revert
  try {
    await sep.simulateContract({ address: resolver, abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(fullName), key, 'x'], account: agentAddr });
    return true;
  } catch { return false; }
}

async function ensureResolver(fullName: string, calls: Hex[]): Promise<Address> {
  const salt = perNameSalt(RESOLVER_SALT_TAG, fullName);
  const predicted = await sep.readContract({ address: FACTORY, abi: VERIFIABLE_FACTORY_ABI, functionName: 'predictProxyAddress', args: [owner.address, salt] });
  if (await hasCode(predicted)) { console.log(`   resolver ${fullName}: exists ${predicted}`); return predicted; }
  if (dryRun) { plan.deploys.push(fullName); console.log(`   resolver ${fullName}: WOULD deploy at ${predicted}`); return predicted; }
  const bal = await ownerBalance();
  if (bal < 20_000_000_000_000_000n) throw new Error(`owner balance ${formatEther(bal)} ETH below 0.02 — refuel before deploying ${fullName} (re-run is idempotent and resumes here)`);
  const initData = encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'initialize', args: [[{ account: owner.address, roleBitmap: RESOLVER_ADMIN_BITMAP }], calls] });
  await wait(await ownerW.writeContract({ address: FACTORY, abi: VERIFIABLE_FACTORY_ABI, functionName: 'deployProxy', args: [RESOLVER_IMPL, salt, initData] }), `deploy ${fullName} (${calls.length} records)`);
  assert.ok(await hasCode(predicted), `${fullName}: no code at predicted ${predicted}`);
  return predicted;
}

async function ensureRegistered(sub: Address, label: string, resolver: Address) {
  const cur = await sep.readContract({ address: sub, abi: REGISTRY_ABI, functionName: 'getResolver', args: [label] });
  if (cur !== ZERO) {
    assert.equal(cur.toLowerCase(), resolver.toLowerCase(), `${label} resolves through an unexpected resolver`);
    console.log(`   register ${label}: exists`);
    return true;
  }
  if (dryRun) { plan.registers.push(label); console.log(`   register ${label}: WOULD register -> ${resolver}`); return; }
  await wait(await ownerW.writeContract({ address: sub, abi: REGISTRY_ABI, functionName: 'register', args: [label, owner.address, ZERO, resolver, SUBNAME_ROLE_BITMAP, PARENT_EXPIRY] }), `register ${label}`);
  return false;
}

async function syncTexts(resolver: Address, name: string, records: readonly (readonly [string, string])[], updatedAt?: string) {
  const current = await Promise.all(records.map(([key]) => sep.getEnsText({
    name, key, universalResolverAddress: ENS_SEPOLIA.universalResolver as Address,
  })));
  const changed = records.filter(([key, value], index) => (current[index] ?? '') !== value);
  if (!changed.length) return;
  if (dryRun) {
    plan.writes.push(name);
    console.log(`   WOULD update ${name}: ${changed.map(([key]) => key).join(', ')}`);
    return;
  }
  const dns = dnsEncode(name);
  const calls = changed.map(([key, value]) => setText([dns, key, value]));
  if (updatedAt) calls.push(setText([dns, ENS_KEYS.updatedAt, updatedAt]));
  await wait(await ownerW.writeContract({ address: resolver, abi: RESOLVER_ABI, functionName: 'multicall', args: [calls] }), `update ${name}`);
}

async function ensureSetterGrants(resolver: Address, fullName: string, keys: readonly string[]) {
  if (await agentCanSet(resolver, fullName, keys[0])) { console.log(`   grants ${fullName}: already granted`); return; }
  if (dryRun) { plan.grants.push(fullName); console.log(`   grants ${fullName}: WOULD grant ${keys.length} setter roles to agent`); return; }
  const calls = keys.map((k) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'grantSetterRoles', args: [setText(['0x', k, '']), agentAddr] }));
  await wait(await ownerW.writeContract({ address: resolver, abi: RESOLVER_ABI, functionName: 'multicall', args: [calls] }), `grant ${keys.length} setters on ${fullName}`);
}

async function main() {
  if (urls) return runUrls();
  console.log(`=== setup-ens.ts ${dryRun ? '(DRY RUN)' : ''} — parent ${PARENT} ===`);
  console.log(`owner ${owner.address}  agent ${agentAddr}`);
  const startBal = await ownerBalance();
  console.log(`owner balance ${formatEther(startBal)} ETH\n`);

  // 0. preflight
  const rawId = BigInt(labelhash(parentLabel));
  const tokenId = await sep.readContract({ address: ETH_REGISTRY, abi: REGISTRY_ABI, functionName: 'getTokenId', args: [rawId] });
  const pOwner = await sep.readContract({ address: ETH_REGISTRY, abi: REGISTRY_ABI, functionName: 'ownerOf', args: [tokenId] });
  assert.equal(pOwner.toLowerCase(), owner.address.toLowerCase(), 'owner does not own the parent');

  // 1. Reuse the subregistry.
  const sub = await sep.readContract({ address: ETH_REGISTRY, abi: REGISTRY_ABI, functionName: 'getSubregistry', args: [parentLabel] });
  assert.notEqual(sub, ZERO, 'parent has no subregistry — run the spike first');
  console.log(`1. subregistry (reused): ${sub}`);

  // 2. parent resolver + records + setResolver
  console.log('2. parent resolver');
  const parentDns = dnsEncode(PARENT);
  const parentCalls = [
    setText([parentDns, ENS_KEYS.services, SERVICES.map((s) => s.label).join(',')]),
    setText([parentDns, ENS_KEYS.contract, contractRec]),
    setText([parentDns, 'description', 'Netted: liquidity-aware agent credit network on Hedera.']),
  ];
  const parentResolver = await ensureResolver(PARENT, parentCalls);
  const curParentResolver = await sep.readContract({ address: ETH_REGISTRY, abi: REGISTRY_ABI, functionName: 'getResolver', args: [parentLabel] });
  if (curParentResolver.toLowerCase() !== parentResolver.toLowerCase()) {
    if (dryRun) { plan.writes.push('setResolver(parent)'); console.log('   WOULD setResolver(parent)'); }
    else await wait(await ownerW.writeContract({ address: ETH_REGISTRY, abi: REGISTRY_ABI, functionName: 'setResolver', args: [rawId, parentResolver] }), 'setResolver(parent)');
  } else console.log('   parent resolver already set on the ETH registry');
  if (curParentResolver.toLowerCase() === parentResolver.toLowerCase()) {
    await syncTexts(parentResolver, PARENT, [[ENS_KEYS.services, SERVICES.map((s) => s.label).join(',')]]);
  }

  // 3. grants: REGISTRAR on subregistry + fleet/pruned setters on the parent resolver -> agent
  console.log('3. agent grants');
  const hasRegistrar = await sep.readContract({ address: sub, abi: REGISTRY_ABI, functionName: 'hasRootRoles', args: [REGISTRY_ROLE.REGISTRAR, agentAddr] });
  if (!hasRegistrar) {
    if (dryRun) { plan.grants.push('REGISTRAR(subregistry)'); console.log('   WOULD grantRootRoles(REGISTRAR, agent) on subregistry'); }
    else await wait(await ownerW.writeContract({ address: sub, abi: REGISTRY_ABI, functionName: 'grantRootRoles', args: [REGISTRY_ROLE.REGISTRAR, agentAddr] }), 'grantRootRoles(REGISTRAR, agent)');
  } else console.log('   REGISTRAR already granted to agent');
  await ensureSetterGrants(parentResolver, PARENT, [ENS_KEYS.fleet, ENS_KEYS.pruned]);

  // 4. members
  console.log('4. members');
  for (const m of MEMBERS) {
    const a = agents[m.account];
    const fullName = `${m.label}.${PARENT}`;
    const dns = dnsEncode(fullName);
    const mem = await hedera.readContract({ address: netted, abi: nettedAbi, functionName: 'getMember', args: [a.evm] }) as { status: number; creditLimit: bigint; outstanding: bigint; deposit: bigint };
    assert.equal(mem.status, 1, `${m.label} is not an active member`);
    const now = Math.floor(Date.now() / 1000).toString();
    const calls = [
      setAddress([dns, BigInt(COIN_TYPE.eth), a.evm]),
      setAddress([dns, BigInt(COIN_TYPE.hederaEvm), a.evm]),
      setText([dns, ENS_KEYS.member, 'true']),
      setText([dns, ENS_KEYS.role, m.label]),
      setText([dns, ENS_KEYS.hederaAccount, a.accountId]),
      setText([dns, ENS_KEYS.capabilities, m.capabilities]),
      setText([dns, ENS_KEYS.settlementToken, settlement]),
      setText([dns, ENS_KEYS.paymentSchemes, 'netted-iou,exact']),
      setText([dns, ENS_KEYS.contract, contractRec]),
      setText([dns, 'description', `${m.label} agent in the Netted economy.`]),
      setText([dns, ENS_KEYS.status, STATUS[mem.status] ?? 'active']),
      setText([dns, ENS_KEYS.creditLimit, lusd(mem.creditLimit)]),
      setText([dns, ENS_KEYS.outstanding, lusd(mem.outstanding)]),
      setText([dns, ENS_KEYS.deposit, lcol(mem.deposit)]),
      setText([dns, ENS_KEYS.updatedAt, now]),
    ];
    const resolver = await ensureResolver(fullName, calls);
    await ensureSetterGrants(resolver, fullName, AGENT_DYNAMIC_KEYS);
    if (await ensureRegistered(sub, m.label, resolver)) {
      await syncTexts(resolver, fullName, [
        [ENS_KEYS.capabilities, m.capabilities],
        [ENS_KEYS.status, STATUS[mem.status]],
        [ENS_KEYS.creditLimit, lusd(mem.creditLimit)],
        [ENS_KEYS.outstanding, lusd(mem.outstanding)],
        [ENS_KEYS.deposit, lcol(mem.deposit)],
      ], now);
    }
    (setupRecord.names as Record<string, unknown>)[fullName] = { resolver, member: true, role: m.label };
  }

  // 5. service names
  console.log('5. service names');
  for (const s of SERVICES) {
    const a = s.account === 'netted-agent' ? { accountId: await hederaAccountId(agentAddr), evm: agentAddr } : agents[s.account];
    const fullName = `${s.label}.${PARENT}`;
    const dns = dnsEncode(fullName);
    const calls = [
      setAddress([dns, BigInt(COIN_TYPE.eth), a.evm]),
      setAddress([dns, BigInt(COIN_TYPE.hederaEvm), a.evm]),
      setText([dns, ENS_KEYS.member, 'false']),
      setText([dns, ENS_KEYS.role, s.label]),
      setText([dns, ENS_KEYS.hederaAccount, a.accountId]),
      ...(s.capabilities ? [setText([dns, ENS_KEYS.capabilities, s.capabilities])] : []),
      ...(s.label === 'data' ? [setText([dns, ENS_KEYS.settlementToken, settlement]), setText([dns, ENS_KEYS.paymentSchemes, 'exact'])] : []),
      setText([dns, ENS_KEYS.contract, contractRec]),
      setText([dns, 'description', `${s.label} service in the Netted economy.`]),
    ];
    const resolver = await ensureResolver(fullName, calls);
    await ensureRegistered(sub, s.label, resolver);
    (setupRecord.names as Record<string, unknown>)[fullName] = { resolver, member: false, role: s.label };
  }

  // 6. netted.fleet (Tier-1 convenience: the relay will own this once built, spec 07 section 10.5/12)
  console.log('6. netted.fleet (Tier-1 bootstrap write by owner)');
  const desiredFleet = MEMBERS.map((m) => m.label).join(',');
  const curFleet = await sep.getEnsText({ name: PARENT, key: ENS_KEYS.fleet, universalResolverAddress: ENS_SEPOLIA.universalResolver as Address }).catch(() => null);
  if (curFleet === desiredFleet) console.log(`   netted.fleet already "${desiredFleet}"`);
  else if (dryRun) { plan.writes.push('netted.fleet'); console.log(`   WOULD set netted.fleet = "${desiredFleet}" (current: ${curFleet ?? 'empty'})`); }
  else await wait(await ownerW.writeContract({ address: parentResolver, abi: RESOLVER_ABI, functionName: 'setText', args: [parentDns, ENS_KEYS.fleet, desiredFleet] }), 'setText(netted.fleet)');

  // 7. grant tests (read-only) on a real member name
  console.log('7. grant tests on writer.' + PARENT);
  const writerResolver = (setupRecord.names as Record<string, { resolver: Address }>)[`writer.${PARENT}`]?.resolver;
  if (writerResolver && !dryRun) {
    const t1 = await sep.readContract({ address: writerResolver, abi: RESOLVER_ABI, functionName: 'hasRootRoles', args: [RESOLVER_ROLE.SET_TEXT, agentAddr] });
    const t2 = await agentCanSet(writerResolver, `writer.${PARENT}`, ENS_KEYS.status);
    const t3 = await agentCanSet(writerResolver, `writer.${PARENT}`, 'description');
    console.log(`   T1 hasRootRoles(SET_TEXT, agent) == false : ${!t1 ? '✅' : '❌ (' + t1 + ')'}`);
    console.log(`   T2 agent can set netted.status           : ${t2 ? '✅' : '❌'}`);
    console.log(`   T3 agent cannot set description           : ${!t3 ? '✅' : '❌'}`);
  }

  if (dryRun) {
    console.log('\n=== DRY RUN PLAN ===');
    console.log('resolver deploys :', plan.deploys.length, plan.deploys.join(', '));
    console.log('registrations    :', plan.registers.length, plan.registers.join(', '));
    console.log('grant actions    :', plan.grants.length, plan.grants.join(', '));
    console.log('record writes    :', plan.writes.length, plan.writes.join(', '));
    const estDeploy = 1_700_000n * BigInt(plan.deploys.length);
    const estOther = 220_000n * BigInt(plan.registers.length) + 160_000n * BigInt(plan.grants.length) + 90_000n * BigInt(plan.writes.length);
    const gasPrice = await sep.getGasPrice();
    const cost = (estDeploy + estOther) * gasPrice;
    console.log(`est gas ~${estDeploy + estOther} @ ${formatEther(gasPrice * 10n ** 9n)} (gwei*1e9) => ~${formatEther(cost)} ETH`);
    console.log(`owner balance ${formatEther(startBal)} ETH — ${startBal > cost ? 'sufficient' : 'INSUFFICIENT'}`);
    return;
  }

  writeFileSync(new URL('../data/ens-setup.json', import.meta.url), JSON.stringify(setupRecord, null, 2) + '\n', { mode: 0o600 });
  const endBal = await ownerBalance();
  console.log(`\nowner balance ${formatEther(endBal)} ETH (spent ${formatEther(startBal - endBal)})`);
  console.log('names:');
  for (const [name, info] of Object.entries(setupRecord.names as Record<string, { resolver: string }>)) {
    console.log(`  https://sepolia.app.ens.domains/${name}  resolver ${info.resolver}`);
  }
}

type UrlTarget = { name: string; records: [string, string][] };

function memberSells(label: string): AgentSell[] {
  const offers = (catalogServices as Record<string, Record<string, readonly [number, readonly string[]]>>)[label];
  if (!offers) return [];
  return Object.entries(offers).map(([service, [price]]) => ({ service, price: String(units(price)) }));
}

/** Decisions 1–6: which names get url / agent-endpoint[web] / agent-endpoint[a2a] / x402 / agent-context. */
function buildUrlTargets(): UrlTarget[] {
  const web = ENS_KEYS.agentEndpointWeb, a2a = ENS_KEYS.agentEndpointA2a, ctxKey = ENS_KEYS.agentContext;
  const common = (): [string, string][] => [['url', DASH], [web, DASH]];
  const t: UrlTarget[] = [];

  // Members: url + web + agent-context (sellable services + prices from the catalog, pay = netted-iou/exact).
  // No a2a and no x402 — members are not publicly reachable through the tunnel today.
  for (const m of MEMBERS) {
    const name = `${m.label}.${PARENT}`;
    const context = buildAgentContext({
      name, role: m.label, sells: memberSells(m.label),
      pay: { assets: [settlement], schemes: ['netted-iou', 'exact'] }, netted: contractRec,
    });
    t.push({ name, records: [...common(), [ctxKey, context]] });
  }

  // data: url + web + a2a card are phase 1 (Vercel only, no tunnel host). netted.x402Endpoint and
  // the data agent-context embed the tunnel host, so they are deferred to phase 2.
  {
    const name = `data.${PARENT}`;
    const records: [string, string][] = [...common(), [a2a, cardUrl('data')]];
    if (!phase1) {
      const x402 = `${EDGE}/data/v1`;
      // decision 4: keep lcol-price and the per-label forecast; drop the no-label /forecast
      // ("forecast-bulk") until its route is tunnel-tested in phase 2.
      const sells: AgentSell[] = [
        { service: 'lcol-price', price: String(dataPrice.spot), url: `${x402}/lcol/price` },
        { service: 'forecast', price: String(dataPrice.forecast), url: `${x402}/forecast/{label}` },
      ];
      const context = buildAgentContext({
        name, role: 'data', sells, pay: { assets: [settlement], schemes: ['exact'] },
        a2a: cardUrl('data'), x402, netted: contractRec,
      });
      records.push([ENS_KEYS.x402Endpoint, x402], [ctxKey, context]);
    }
    t.push({ name, records });
  }

  // netted-agent: url + web + a2a card + agent-context. Free quote API, so no priced sells and no x402.
  {
    const name = `netted-agent.${PARENT}`;
    const context = buildAgentContext({
      name, role: 'netted-agent',
      note: 'Credit, bridge, liquidation and recovery officer; serves free quote evaluations over A2A.',
      a2a: cardUrl('netted-agent'), netted: contractRec,
    });
    t.push({ name, records: [...common(), [a2a, cardUrl('netted-agent')], [ctxKey, context]] });
  }

  // market (customer) + solvers: url + web + a minimal agent-context. No a2a/x402/sells.
  t.push({ name: `market.${PARENT}`, records: [...common(), [ctxKey, buildAgentContext({
    name: `market.${PARENT}`, role: 'market',
    note: 'Demonstration customer: places outside orders (reports, charts) that the fleet fulfils.',
  })]] });
  for (const label of ['solver-a', 'solver-b']) {
    t.push({ name: `${label}.${PARENT}`, records: [...common(), [ctxKey, buildAgentContext({
      name: `${label}.${PARENT}`, role: label, netted: contractRec,
      note: 'Clearing solver: proposes debt-cycle clearings to the Netted contract and earns solver rewards.',
    })]] });
  }

  // editor-2 (regrown, not joined): url + web + agent-context only, and the context must NOT claim it
  // can trade or sell (decision 6) — no sells, no pay, no netted reference.
  {
    const name = `editor-2.${PARENT}`;
    const context = buildAgentContext({
      name, role: 'editor', replaces: `editor.${PARENT}`,
      note: 'Regrown replacement for editor.netted.eth. Registered in ENS but not joined to the Netted contract, so it cannot trade or settle yet.',
    });
    t.push({ name, records: [...common(), [ctxKey, context]] });
  }

  return t;
}

async function runUrls() {
  console.log(`=== setup-ens.ts --urls ${phase1 ? '[PHASE 1 — no tunnel host]' : '[FULL]'} ${dryRun ? '(DRY RUN)' : '(LIVE)'} — parent ${PARENT} ===`);
  assert.ok(DASH, 'Set DASHBOARD_URL in .env');
  if (!phase1) assert.ok(EDGE, 'Set PUBLIC_EDGE_URL in .env (phase 2 records need the tunnel/Render host)');
  const startBal = await ownerBalance();
  console.log(`owner ${owner.address}  balance ${formatEther(startBal)} ETH`);
  console.log(`dashboard ${DASH}${phase1 ? '' : `\nedge      ${EDGE}`}\n`);

  const setup = JSON.parse(readFileSync(new URL('../data/ens-setup.json', import.meta.url), 'utf8')) as { names: Record<string, { resolver: Address }> };
  const targets = buildUrlTargets();
  const ur = ENS_SEPOLIA.universalResolver as Address;

  // Belt-and-suspenders: in phase 1 no record value may contain the tunnel host.
  if (phase1 && EDGE) {
    const host = new URL(EDGE).host;
    for (const { name, records } of targets) {
      for (const [key, value] of records) {
        assert.ok(!value.includes(host), `phase 1 leak: ${name} ${key} contains tunnel host ${host}`);
      }
    }
  }

  let changedNames = 0, changedRecords = 0;
  for (const { name, records } of targets) {
    const resolver = setup.names[name]?.resolver;
    assert.ok(resolver, `no resolver for ${name} in data/ens-setup.json — run setup-ens.ts (without --urls) first`);
    const current = await Promise.all(records.map(([key]) =>
      sep.getEnsText({ name, key, universalResolverAddress: ur }).catch(() => null)));
    console.log(`\n${name}  (resolver ${resolver})`);
    const changed: [string, string][] = [];
    records.forEach(([key, value], i) => {
      const same = (current[i] ?? '') === value;
      if (!same) changed.push([key, value]);
      const mark = same ? '=' : '~';
      if (key === ENS_KEYS.agentContext) {
        console.log(`  ${mark} ${key}:`);
        console.log(JSON.stringify(JSON.parse(value), null, 2).split('\n').map((l) => `      ${l}`).join('\n'));
      } else {
        console.log(`  ${mark} ${key} = ${value}`);
      }
    });
    if (changed.length) { changedNames++; changedRecords += changed.length; }
    else console.log('  (all current — nothing to write)');

    if (!dryRun && changed.length) {
      assert.ok(await hasCode(resolver), `${name}: no code at resolver ${resolver}`);
      const dns = dnsEncode(name);
      const calls = changed.map(([key, value]) => setText([dns, key, value]));
      await wait(await ownerW.writeContract({ address: resolver, abi: RESOLVER_ABI, functionName: 'multicall', args: [calls] }), `write ${changed.length} record(s) to ${name}`);
      const after = await Promise.all(changed.map(([key]) => sep.getEnsText({ name, key, universalResolverAddress: ur }).catch(() => null)));
      changed.forEach(([key, value], i) => {
        const ok = (after[i] ?? '') === value;
        console.log(`    read-back ${key}: ${ok ? '✅' : '❌ got ' + (after[i] ?? 'null')}`);
        assert.ok(ok, `${name} ${key} read-back mismatch`);
      });
    }
  }

  console.log(`\n=== ${dryRun ? 'DRY RUN ' : ''}SUMMARY ===`);
  console.log(`names needing writes : ${changedNames} / ${targets.length}`);
  console.log(`records to write     : ${changedRecords}`);
  if (dryRun) {
    const estGas = BigInt(changedNames) * 50_000n + BigInt(changedRecords) * 33_000n; // one multicall per name
    const gasPrice = await sep.getGasPrice();
    const cost = estGas * gasPrice;
    console.log(`est gas ~${estGas} @ ${formatEther(gasPrice * 10n ** 9n)} (gwei*1e9) => ~${formatEther(cost)} ETH`);
    console.log(`owner balance ${formatEther(startBal)} ETH — ${startBal > cost ? 'sufficient' : 'INSUFFICIENT'}`);
    console.log('\nDRY RUN — nothing sent. Review above, then re-run without --dry-run to write.');
    return;
  }
  const endBal = await ownerBalance();
  console.log(`\nowner balance ${formatEther(endBal)} ETH (spent ${formatEther(startBal - endBal)})`);
}

async function hederaAccountId(evm: Address): Promise<string> {
  const m = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${evm}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return m?.account ?? '';
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
