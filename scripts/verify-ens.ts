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
    if (isMember) {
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

  console.log('\n2. parent netted.fleet:');
  const fleet = await text(PARENT, ENS_KEYS.fleet);
  const expectedFleet = catalog.map(({ label }) => label).sort();
  assert.deepEqual(fleet?.split(',').sort(), expectedFleet);
  console.log('   netted.fleet =', fleet);
  const services = await text(PARENT, ENS_KEYS.services);
  assert.deepEqual(services?.split(',').sort(), ['data', 'market', 'netted-agent', 'solver-a', 'solver-b']);
  console.log('   netted.services =', services);
  console.log('   netted.contract =', await text(PARENT, ENS_KEYS.contract));

  console.log('\n3. FleetDirectory helper (packages/shared):');
  const sub = await sep.readContract({ address: ENS_SEPOLIA.ethRegistry as Address, abi: REGISTRY_ABI, functionName: 'getSubregistry', args: [PARENT.split('.')[0]] }) as Address;
  const dir = createEnsFleetDirectory({ client: sep, parent: PARENT, subregistry: sub });
  const members = await dir.members();
  assert.deepEqual(members.map(({ label }) => label).sort(), expectedFleet);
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
