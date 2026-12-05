import assert from 'node:assert/strict';
import { createPublicClient, formatUnits, http, type Address } from 'viem';
import { sepolia } from 'viem/chains';
import { readFileSync } from 'node:fs';
import {
  ENS_SEPOLIA, REGISTRY_ABI, RESOLVER_ABI, RESOLVER_ROLE, ENS_KEYS, COIN_TYPE, dnsEncode,
  createEnsFleetDirectory,
} from '../packages/shared/dist/index.js';
import { readRootEnv } from './env.js';
import { customerAndData, members as catalog } from '../packages/shared/src/fleet-catalog.ts';
import { makeTestnet } from './testnet.js';

const env = readRootEnv();
const PARENT = env.ENS_PARENT ?? 'netted.eth';
const UR = ENS_SEPOLIA.universalResolver as Address;
const agentAddr = env.NETTED_AGENT_ADDRESS! as Address;
const sep = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const setup = JSON.parse(readFileSync(new URL('../data/ens-setup.json', import.meta.url), 'utf8')) as { names: Record<string, { resolver: Address }> };
const agentsJson = JSON.parse(readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8')) as Record<string, { evm: string; accountId: string }>;
const { publicClient: hedera, read } = makeTestnet();

const text = (name: string, key: string) => sep.getEnsText({ name, key, universalResolverAddress: UR });
const addr = (name: string, coinType: bigint) => sep.getEnsAddress({ name, coinType, universalResolverAddress: UR });

async function agentCanSet(resolver: Address, fullName: string, key: string) {
  try { await sep.simulateContract({ address: resolver, abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(fullName), key, 'x'], account: agentAddr }); return true; }
  catch { return false; }
}

async function main() {
  console.log('=== independent ENS verification (viem, Universal Resolver) ===\n');

  // Regrow-aware: the static catalog is the bootstrap topology; a legitimate regrow diverges from
  // it (a label pruned, a replacement spawned). Read the live fleet/pruned/replaces as truth.
  const csvOf = (v: string | null) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const liveFleet = csvOf(await text(PARENT, ENS_KEYS.fleet));
  const prunedSet = new Set(csvOf(await text(PARENT, ENS_KEYS.pruned)));
  const catalogLabels = new Set(catalog.map((c) => c.label));
  const replacedBy = new Map<string, string>(); // prunedLabel -> replacement label (from netted.replaces)
  for (const label of liveFleet) {
    if (catalogLabels.has(label)) continue;
    const r = await text(`${label}.${PARENT}`, ENS_KEYS.replaces);
    if (r) replacedBy.set(r, label);
  }

  console.log('1. resolve names directly (addr incl. Hedera coin 2147483944):');
  for (const { label, account: acct, capabilities } of [...catalog, ...customerAndData]) {
    const name = `${label}.${PARENT}`;
    const [eth, hed, role, status, caps, hacct, member] = await Promise.all([
      addr(name, BigInt(COIN_TYPE.eth)), addr(name, BigInt(COIN_TYPE.hederaEvm)),
      text(name, ENS_KEYS.role), text(name, ENS_KEYS.status), text(name, ENS_KEYS.capabilities), text(name, ENS_KEYS.hederaAccount),
      text(name, ENS_KEYS.member),
    ]);
    const expected = agentsJson[acct].evm.toLowerCase();
    assert.equal(hed?.toLowerCase(), expected, `${name} Hedera address`);
    assert.equal(eth?.toLowerCase(), expected, `${name} EVM address`);
    assert.equal(role, label);
    assert.equal(hacct, agentsJson[acct].accountId);
    assert.equal(caps ?? '', capabilities);
    const isMember = catalog.some((entry) => entry.label === label);
    assert.equal(member, String(isMember));
    if (isMember && prunedSet.has(label)) {
      assert.equal(status, 'pruned', `${name} is pruned, so its ENS status must read 'pruned'`);
    } else if (isMember) {
      assert.equal(status, 'active');
      const [onchain, credit, deposit] = await Promise.all([
        hedera.readContract({ ...read, functionName: 'getMember', args: [agentsJson[acct].evm as Address] }),
        text(name, ENS_KEYS.creditLimit),
        text(name, ENS_KEYS.deposit),
      ]);
      assert.equal(credit, formatUnits(onchain.creditLimit, 6)); // LUSD, decimal format
      assert.equal(deposit, formatUnits(onchain.deposit, 8));     // LCOL, decimal format
    }
    console.log(`   ${name}: addr60=${eth} hedera=${hed}`);
    console.log(`      role=${role} status=${status} capabilities=${caps} hederaAccount=${hacct}`);
  }

  if (replacedBy.size) {
    console.log('\n1b. regrown replacements (spawned, not joined on-chain):');
    for (const [pruned, repl] of replacedBy) {
      const name = `${repl}.${PARENT}`;
      const [role, replaces, hed, member] = await Promise.all([
        text(name, ENS_KEYS.role), text(name, ENS_KEYS.replaces),
        addr(name, BigInt(COIN_TYPE.hederaEvm)), text(name, ENS_KEYS.member),
      ]);
      assert.ok(prunedSet.has(pruned), `${name} replaces ${pruned}, which is not in netted.pruned`);
      assert.equal(replaces, pruned, `${name} netted.replaces`);
      assert.equal(member, 'true');
      assert.ok(hed, `${name} has no Hedera address record`);
      const onchain = await hedera.readContract({ ...read, functionName: 'getMember', args: [hed as Address] });
      const joined = Number(onchain.status) !== 0;
      assert.equal(joined, false, `${name} must NOT be joined to the contract (regrown placeholder)`);
      console.log(`   ${name}: role=${role} replaces=${replaces} hederaEvm=${hed} joinedOnChain=${joined}`);
    }
  }

  console.log('\n2. parent netted.fleet:');
  const fleet = await text(PARENT, ENS_KEYS.fleet);
  const expectedFleet = catalog.map(({ label }) => (prunedSet.has(label) ? replacedBy.get(label) ?? label : label)).sort();
  assert.deepEqual(fleet?.split(',').sort(), expectedFleet);
  console.log('   netted.fleet =', fleet);
  console.log('   netted.pruned =', (await text(PARENT, ENS_KEYS.pruned)) || '(empty)');
  const services = await text(PARENT, ENS_KEYS.services);
  assert.deepEqual(services?.split(',').sort(), ['data', 'market', 'netted-agent', 'solver-a', 'solver-b']);
  console.log('   netted.services =', services);
  console.log('   netted.contract =', await text(PARENT, ENS_KEYS.contract));

  console.log('\n3. FleetDirectory helper (packages/shared):');
  const sub = await sep.readContract({ address: ENS_SEPOLIA.ethRegistry as Address, abi: REGISTRY_ABI, functionName: 'getSubregistry', args: [PARENT.split('.')[0]] }) as Address;
  const dir = createEnsFleetDirectory({ client: sep, parent: PARENT, subregistry: sub });
  const members = await dir.members();
  // members() returns active/at_risk only; a pruned member and a not-yet-joined replacement are excluded.
  const expectedActive = catalog.filter(({ label }) => !prunedSet.has(label)).map(({ label }) => label).sort();
  assert.deepEqual(members.map(({ label }) => label).sort(), expectedActive);
  console.log('   members():', members.map((m) => `${m.label}(${m.role},${m.status})`).join(', '));
  const sellers = await dir.sellersOf('analysis');
  assert.deepEqual(sellers.map(({ label }) => label).sort(), ['analyst', 'sage']);
  console.log('   sellersOf("analysis"):', sellers.map((m) => m.label).join(', '));
  assert.equal(await dir.resolve('not-a-netted-agent'), null);

  console.log('\n4. resolver grants on an existing and a new member:');
  for (const label of ['analyst', 'scout']) {
    const name = `${label}.${PARENT}`;
    const resolver = setup.names[name].resolver;
    const [root, status, description] = await Promise.all([
      sep.readContract({ address: resolver, abi: RESOLVER_ABI, functionName: 'hasRootRoles', args: [RESOLVER_ROLE.SET_TEXT, agentAddr] }),
      agentCanSet(resolver, name, ENS_KEYS.status),
      agentCanSet(resolver, name, 'description'),
    ]);
    assert.deepEqual([root, status, description], [false, true, false]);
    console.log(`   ${name}: root SET_TEXT=${root}, netted.status=${status}, description=${description}`);
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
