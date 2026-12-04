import { createPublicClient, http, type Address, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { readFileSync } from 'node:fs';
import {
  ENS_SEPOLIA, REGISTRY_ABI, RESOLVER_ABI, RESOLVER_ROLE, ENS_KEYS, COIN_TYPE, dnsEncode,
  createEnsFleetDirectory,
} from '../packages/shared/dist/index.js';
import { readRootEnv } from './env.js';

const env = readRootEnv();
const PARENT = env.ENS_PARENT ?? 'netted.eth';
const UR = ENS_SEPOLIA.universalResolver as Address;
const agentAddr = env.NETTED_AGENT_ADDRESS! as Address;
const sep = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const setup = JSON.parse(readFileSync(new URL('../data/ens-setup.json', import.meta.url), 'utf8')) as { names: Record<string, { resolver: Address }> };
const agentsJson = JSON.parse(readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8')) as Record<string, { evm: string }>;

const text = (name: string, key: string) => sep.getEnsText({ name, key, universalResolverAddress: UR });
const addr = (name: string, coinType: bigint) => sep.getEnsAddress({ name, coinType, universalResolverAddress: UR });

async function agentCanSet(resolver: Address, fullName: string, key: string) {
  try { await sep.simulateContract({ address: resolver, abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(fullName), key, 'x'], account: agentAddr }); return true; }
  catch { return false; }
}

async function main() {
  console.log('=== independent ENS verification (viem, Universal Resolver) ===\n');

  console.log('1. resolve names directly (addr incl. Hedera coin 2147483944):');
  for (const [label, acct] of [['writer', 'member-a'], ['sage', 'member-c']]) {
    const name = `${label}.${PARENT}`;
    const [eth, hed, role, status, caps, hacct] = await Promise.all([
      addr(name, BigInt(COIN_TYPE.eth)), addr(name, BigInt(COIN_TYPE.hederaEvm)),
      text(name, ENS_KEYS.role), text(name, ENS_KEYS.status), text(name, ENS_KEYS.capabilities), text(name, ENS_KEYS.hederaAccount),
    ]);
    const expected = agentsJson[acct].evm.toLowerCase();
    const ok = hed?.toLowerCase() === expected && eth?.toLowerCase() === expected;
    console.log(`   ${name}: addr60=${eth} hedera=${hed} ${ok ? '✅ match ' + acct : '❌'}`);
    console.log(`      role=${role} status=${status} capabilities=${caps} hederaAccount=${hacct}`);
  }

  console.log('\n2. parent netted.fleet:');
  console.log('   netted.fleet =', await text(PARENT, ENS_KEYS.fleet));
  console.log('   netted.services =', await text(PARENT, ENS_KEYS.services));
  console.log('   netted.contract =', await text(PARENT, ENS_KEYS.contract));

  console.log('\n3. FleetDirectory helper (packages/shared):');
  const sub = await sep.readContract({ address: ENS_SEPOLIA.ethRegistry as Address, abi: REGISTRY_ABI, functionName: 'getSubregistry', args: [PARENT.split('.')[0]] }) as Address;
  const dir = createEnsFleetDirectory({ client: sep, parent: PARENT, subregistry: sub });
  const members = await dir.members();
  console.log('   members():', members.map((m) => `${m.label}(${m.role},${m.status})`).join(', '));
  const sellers = await dir.sellersOf('analysis');
  console.log('   sellersOf("analysis"):', sellers.map((m) => m.label).join(', '));
  const unknown = await dir.resolve('market');
  console.log('   resolve("market") [unregistered] =>', unknown, unknown === null ? '✅ null (existence check works)' : '❌');

  console.log('\n4. grant tests on analyst.' + PARENT + ' (a different real member):');
  const r = setup.names[`analyst.${PARENT}`].resolver;
  const t1 = await sep.readContract({ address: r, abi: RESOLVER_ABI, functionName: 'hasRootRoles', args: [RESOLVER_ROLE.SET_TEXT, agentAddr] });
  const t2 = await agentCanSet(r, `analyst.${PARENT}`, ENS_KEYS.status);
  const t3 = await agentCanSet(r, `analyst.${PARENT}`, 'description');
  console.log(`   T1 agent has NO root SET_TEXT : ${!t1 ? '✅' : '❌'}`);
  console.log(`   T2 agent CAN set netted.status: ${t2 ? '✅' : '❌'}`);
  console.log(`   T3 agent CANNOT set description: ${!t3 ? '✅' : '❌'}`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
