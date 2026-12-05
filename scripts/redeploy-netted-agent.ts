/**
 * Redeploy netted-agent's resolver with SET_DATA in the admin bitmap (so it can carry ENSIP-28
 * data records), faithfully copying every record the old resolver had, then re-point the name.
 *
 *   node --import tsx scripts/redeploy-netted-agent.ts            # dry-run: capture + plan, send nothing
 *   node --import tsx scripts/redeploy-netted-agent.ts --execute  # deploy new resolver + setResolver
 *
 * Service name => ZERO agent setter grants (correct least-privilege; members keep the 5 keys).
 * Guardrails: 0.05 ETH cap, owner floor 0.03 ETH before owner-signed steps, one writer at a time,
 * no retries, stop at first error. Updates data/ + public/ ens-setup.json for the one new address.
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, encodeFunctionData, formatEther, http,
  type Address, type Hex,
} from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { normalize } from 'viem/ens';
import {
  ENS_SEPOLIA, ENS_CHAIN_ID, REGISTRY_ABI, RESOLVER_ABI, RESOLVER_ROLE, RESOLVER_ADMIN_BITMAP,
  VERIFIABLE_FACTORY_ABI, ENS_KEYS, COIN_TYPE, SUBNAME_ROLE_BITMAP, perNameSalt, dnsEncode, labelhash,
  getTokenId, erc7930, agentRegistrationKey, ERC8004_IDENTITY_REGISTRY_SEPOLIA, getEnsData,
} from '../packages/shared/src/ens.ts';
import { readRootEnv } from './env.js';

const execute = process.argv.includes('--execute');
const TOTAL_CAP = 50_000_000_000_000_000n;
const OWNER_FLOOR = 30_000_000_000_000_000n;
const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const FACTORY = ENS_SEPOLIA.verifiableFactory as Address;
const RESOLVER_IMPL = ENS_SEPOLIA.permissionedResolverImpl as Address;
const UR = ENS_SEPOLIA.universalResolver as Address;
const NEW_SALT_TAG = 'netted.resolver.v2'; // distinct from the original so the address differs

const env = readRootEnv();
const PARENT = env.ENS_PARENT ?? 'netted.eth';
const LABEL = 'netted-agent';
const NAME = `${LABEL}.${PARENT}`;
const agentAddr = env.NETTED_AGENT_ADDRESS! as Address;

const setupPathData = new URL('../data/ens-setup.json', import.meta.url);
const setupPathPublic = new URL('../apps/dashboard/public/ens-setup.json', import.meta.url);
const setup = JSON.parse(readFileSync(setupPathData, 'utf8')) as { parent: string; names: Record<string, { resolver: Address; member: boolean; role: string }> };
const oldResolver = setup.names[NAME].resolver;
const erc8004 = JSON.parse(readFileSync(new URL('../data/erc8004.json', import.meta.url), 'utf8')) as { agents: Record<string, { agentId: string }> };
const agentId = erc8004.agents[NAME].agentId;
const regKey = agentRegistrationKey(erc7930(ENS_CHAIN_ID, ERC8004_IDENTITY_REGISTRY_SEPOLIA), agentId);

const owner = privateKeyToAccount(`0x${env.SEPOLIA_OWNER_KEY!.replace(/^0x/i, '')}` as Hex);
const sep = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const ownerW = createWalletClient({ account: owner, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });

const setText = (args: [Hex, string, string]) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args });
const setAddr = (args: [Hex, bigint, Hex]) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setAddress', args });

const TEXT_KEYS = [
  ENS_KEYS.member, ENS_KEYS.role, ENS_KEYS.hederaAccount, ENS_KEYS.capabilities,
  ENS_KEYS.settlementToken, ENS_KEYS.paymentSchemes, ENS_KEYS.contract, ENS_KEYS.x402Endpoint,
  ENS_KEYS.agentId, ENS_KEYS.status, 'description', regKey,
];
const ADDR_COINS: [string, bigint][] = [['eth', BigInt(COIN_TYPE.eth)], ['hederaEvm', BigInt(COIN_TYPE.hederaEvm)]];

let spent = 0n;
const eth = (v: bigint) => `${formatEther(v)} ETH`;
async function wait(hash: Hex, label: string) {
  const r = await sep.waitForTransactionReceipt({ hash, retryCount: 0 });
  assert.equal(r.status, 'success', `${label} reverted (${hash})`);
  spent += r.gasUsed * r.effectiveGasPrice;
  console.log(`   ${label}: ${hash} — gas ${r.gasUsed} (cumulative ${eth(spent)})`);
  return r;
}

async function captureOld() {
  const dns = dnsEncode(NAME);
  const calls: Hex[] = [];
  const snapshot: Record<string, string> = {};
  for (const [name, coin] of ADDR_COINS) {
    const a = await sep.getEnsAddress({ name: normalize(NAME), coinType: coin, universalResolverAddress: UR }).catch(() => null);
    if (a) { snapshot[`addr:${name}`] = a.toLowerCase(); calls.push(setAddr([dns, coin, a as Hex])); }
  }
  for (const key of TEXT_KEYS) {
    const v = await sep.getEnsText({ name: normalize(NAME), key, universalResolverAddress: UR }).catch(() => null);
    if (v) { snapshot[`text:${key}`] = v; calls.push(setText([dns, key, v])); }
  }
  return { calls, snapshot };
}

async function main() {
  console.log(`redeploy netted-agent resolver — ${execute ? 'EXECUTE' : 'DRY-RUN'}`);
  console.log(`old resolver : ${oldResolver}`);
  console.log(`owner        : ${owner.address}\n`);

  const { calls, snapshot } = await captureOld();
  console.log(`captured ${Object.keys(snapshot).length} records from the old resolver:`);
  for (const [k, v] of Object.entries(snapshot)) console.log(`   ${k} = ${JSON.stringify(v).slice(0, 80)}`);
  assert.ok(snapshot[`text:${regKey}`] === '1', 'the ENSIP-25 agent-registration record was not captured — aborting');

  const salt = perNameSalt(NEW_SALT_TAG, NAME);
  const predicted = await sep.readContract({ address: FACTORY, abi: VERIFIABLE_FACTORY_ABI, functionName: 'predictProxyAddress', args: [owner.address, salt] });
  const already = await sep.getCode({ address: predicted });
  console.log(`\nnew resolver : ${predicted}${already && already !== '0x' ? ' (already deployed — will reuse)' : ''}`);
  assert.notEqual(predicted.toLowerCase(), oldResolver.toLowerCase(), 'new salt collides with old resolver address');

  const gasPrice = await sep.getGasPrice();
  const ownerBal = await sep.getBalance({ address: owner.address });
  const projected = (already && already !== '0x' ? 0n : 1_900_000n) * gasPrice + 90_000n * gasPrice; // deploy + setResolver
  console.log(`owner balance: ${eth(ownerBal)} · gas ${formatEther(gasPrice)} ETH · projected ${eth(projected)} (cap ${eth(TOTAL_CAP)})`);
  assert.ok(projected <= TOTAL_CAP, 'projected cost exceeds cap');

  if (!execute) {
    console.log(`\nWOULD deploy new resolver (${calls.length} record calls, grants=[owner: SET_ADDRESS|SET_TEXT|SET_DATA +admins]), then setResolver(${LABEL}).`);
    console.log('DRY-RUN complete.');
    return;
  }

  if (ownerBal < OWNER_FLOOR) throw new Error(`owner balance ${eth(ownerBal)} below 0.03 ETH floor — stopping before owner-signed steps`);
  const sub = await sep.readContract({ address: ENS_SEPOLIA.ethRegistry as Address, abi: REGISTRY_ABI, functionName: 'getSubregistry', args: [PARENT.split('.')[0]] }) as Address;

  console.log('\n1. deploy new resolver (records seeded in initialize, no agent grants):');
  let newResolver = predicted;
  if (!already || already === '0x') {
    const initData = encodeFunctionData({
      abi: RESOLVER_ABI, functionName: 'initialize',
      args: [[{ account: owner.address, roleBitmap: RESOLVER_ADMIN_BITMAP }], calls],
    });
    await wait(await ownerW.writeContract({ address: FACTORY, abi: VERIFIABLE_FACTORY_ABI, functionName: 'deployProxy', args: [RESOLVER_IMPL, salt, initData] }), `deploy (${calls.length} records)`);
    assert.ok(await sep.getCode({ address: predicted }).then((c) => !!c && c !== '0x'), 'no code at predicted address');
  } else { console.log('   reusing already-deployed resolver'); }

  console.log('2. re-point the name (setResolver on the subregistry):');
  const tokenId = await getTokenId(sep, sub, labelhash(LABEL));
  await wait(await ownerW.writeContract({ address: sub, abi: REGISTRY_ABI, functionName: 'setResolver', args: [tokenId, newResolver] }), `setResolver(${LABEL})`);
  const nowResolves = await sep.readContract({ address: sub, abi: REGISTRY_ABI, functionName: 'getResolver', args: [LABEL] }) as Address;
  assert.equal(nowResolves.toLowerCase(), newResolver.toLowerCase(), 'getResolver did not return the new resolver');

  console.log('\n3. read-back + diff (new resolver, via Universal Resolver):');
  let diffs = 0;
  for (const [name, coin] of ADDR_COINS) {
    const expected = snapshot[`addr:${name}`];
    if (!expected) continue;
    const got = (await sep.getEnsAddress({ name: normalize(NAME), coinType: coin, universalResolverAddress: UR }))?.toLowerCase() ?? null;
    const ok = got === expected;
    if (!ok) diffs++;
    console.log(`   addr:${name} ${ok ? 'OK' : `MISMATCH (old ${expected} new ${got})`}`);
  }
  for (const key of TEXT_KEYS) {
    const expected = snapshot[`text:${key}`];
    if (expected === undefined) continue;
    const got = await sep.getEnsText({ name: normalize(NAME), key, universalResolverAddress: UR });
    const ok = got === expected;
    if (!ok) diffs++;
    console.log(`   text:${key.slice(0, 40)} ${ok ? 'OK' : `MISMATCH (old ${JSON.stringify(expected)} new ${JSON.stringify(got)})`}`);
  }
  assert.equal(diffs, 0, `${diffs} record(s) did not copy faithfully`);

  console.log('\n4. posture check (service name — agent must hold NO write roles; SET_DATA owner-only):');
  const agentSetText = await sep.simulateContract({ address: newResolver, abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(NAME), ENS_KEYS.status, 'x'], account: agentAddr }).then(() => true).catch(() => false);
  const agentSetData = await sep.simulateContract({ address: newResolver, abi: RESOLVER_ABI, functionName: 'setData', args: [dnsEncode(NAME), 'accounts[296]', '0x1234'], account: agentAddr }).then(() => true).catch(() => false);
  const agentSetTextRoot = await sep.readContract({ address: newResolver, abi: RESOLVER_ABI, functionName: 'hasRootRoles', args: [RESOLVER_ROLE.SET_TEXT, agentAddr] });
  const ownerSetData = await sep.simulateContract({ address: newResolver, abi: RESOLVER_ABI, functionName: 'setData', args: [dnsEncode(NAME), 'accounts[296]', '0x1234'], account: owner.address }).then(() => true).catch(() => false);
  const agentHasSetData = await sep.readContract({ address: newResolver, abi: RESOLVER_ABI, functionName: 'hasRootRoles', args: [RESOLVER_ROLE.SET_DATA, agentAddr] });
  console.log(`   agent can setText            : ${agentSetText}  (expect false)`);
  console.log(`   agent hasRootRoles(SET_TEXT) : ${agentSetTextRoot}  (expect false)`);
  console.log(`   agent can setData            : ${agentSetData}  (expect false)`);
  console.log(`   agent hasRootRoles(SET_DATA) : ${agentHasSetData}  (expect false)`);
  console.log(`   owner can setData            : ${ownerSetData}  (expect true)`);
  assert.deepEqual(
    [agentSetText, agentSetTextRoot, agentSetData, agentHasSetData, ownerSetData],
    [false, false, false, false, true],
    'posture check failed',
  );

  console.log('\n5. update ens-setup.json (data + public):');
  for (const p of [setupPathData, setupPathPublic]) {
    const j = JSON.parse(readFileSync(p, 'utf8'));
    j.names[NAME].resolver = newResolver;
    writeFileSync(p, JSON.stringify(j, null, 2) + '\n');
    console.log(`   ${p.pathname.split('/').slice(-3).join('/')} -> ${newResolver}`);
  }

  console.log(`\nDone. New resolver ${newResolver}. Total spent: ${eth(spent)}`);
}

main().catch((err) => { console.error('\nSTOPPED:', err instanceof Error ? err.message : err); process.exit(1); });
