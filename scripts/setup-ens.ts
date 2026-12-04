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

const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const PARENT_EXPIRY = BigInt('0x6cf2ed40'); // netted.eth expiry (from its registration log)
const dryRun = process.argv.includes('--dry-run');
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

async function hederaAccountId(evm: Address): Promise<string> {
  const m = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${evm}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return m?.account ?? '';
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
