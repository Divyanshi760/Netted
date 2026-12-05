/**
 * Regrow driver: prune `editor` and spawn `editor-2` under netted.eth, triggered through the real
 * officer decision pipeline (HCS decision + exec, with reasonHash) like the credit change.
 *
 *   node --import @netted/shared/service-env --import tsx scripts/regrow.ts            # dry-run
 *   node --import @netted/shared/service-env --import tsx scripts/regrow.ts --execute  # live
 *
 * Sepolia ENS writes are OWNER-signed (the live relay owns the agent key on Sepolia — see the
 * 2026-12-05 note). The HCS decision/exec are agent-signed on Hedera (officer identity + reasonHash).
 * A real Hedera account is created for editor-2 (deployer-funded) but it is NOT joined to the
 * contract. editor-2 carries ENSIP-28 (its own account, signed consent) + netted.replaces=editor,
 * seeded at resolver initialize (SET_DATA fix). Guardrails: 0.05 ETH cap, owner floor 0.03 ETH,
 * one writer at a time, no retries, stop at first error.
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, encodeFunctionData, formatEther, http,
  type Address, type Hex,
} from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { normalize, namehash } from 'viem/ens';
import { AccountCreateTransaction, Client, Hbar, PrivateKey, TransactionId } from '@hashgraph/sdk';
import {
  loadConfig, ENS_SEPOLIA, ENS_CHAIN_ID, REGISTRY_ABI, RESOLVER_ABI, RESOLVER_ADMIN_BITMAP,
  VERIFIABLE_FACTORY_ABI, SUBNAME_ROLE_BITMAP, ENS_KEYS, COIN_TYPE,
  perNameSalt, dnsEncode, labelhash, getEnsData, fleetCatalog,
  consentTypedData, accountsListKey, accountProofKey,
  encodeAccountsList, decodeAccountsList, encodeAccountProof, decodeAccountProof, type Consent,
} from '../packages/shared/src/index.ts';
import { readRootEnv } from './env.js';
import { buildDecision, buildExecution } from '../services/netted-agent/src/hcs/log.ts';
import { createAudit } from '../services/netted-agent/src/audit.ts';

const execute = process.argv.includes('--execute');
const TOTAL_CAP = 50_000_000_000_000_000n;
const OWNER_FLOOR = 30_000_000_000_000_000n;
const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const PARENT_EXPIRY = BigInt('0x6cf2ed40');
const FACTORY = ENS_SEPOLIA.verifiableFactory as Address;
const RESOLVER_IMPL = ENS_SEPOLIA.permissionedResolverImpl as Address;
const UR = ENS_SEPOLIA.universalResolver as Address;
const HEDERA_CHAIN_ID = 296n;
const EXPIRES_AT = BigInt(Math.floor(Date.now() / 1000) + 365 * 24 * 3600);

const PRUNE_LABEL = 'editor';
const NEW_LABEL = 'editor-2';

const env = readRootEnv();
const config = loadConfig(env);
const PARENT = config.ENS_PARENT;
const NAME = `${NEW_LABEL}.${PARENT}`;
const settlement = `eip155:296/erc20:${config.LUSD_EVM}`;
const contractRec = `eip155:296:${config.NETTED_CONTRACT}`;

const setupPath = new URL('../data/ens-setup.json', import.meta.url);
const publicPath = new URL('../apps/dashboard/public/ens-setup.json', import.meta.url);
const setup = JSON.parse(readFileSync(setupPath, 'utf8')) as { names: Record<string, { resolver: Address; member: boolean; role: string }> };
const agentsPath = new URL('../data/agents.json', import.meta.url);
const agents = JSON.parse(readFileSync(agentsPath, 'utf8')) as Record<string, { evm: Address; privateKey: string; accountId: string; role?: string }>;
// Resolve the pruned member's address from the catalog BY LABEL (never hardcode an account key —
// that bug put render's address in the regrow decision instead of editor's).
const pruneAccount = fleetCatalog.find((m) => m.label === PRUNE_LABEL)?.account;
if (!pruneAccount || !agents[pruneAccount]) throw new Error(`cannot resolve address for label ${PRUNE_LABEL}`);
const pruneAddr = agents[pruneAccount].evm;
const editorResolver = setup.names[`${PRUNE_LABEL}.${PARENT}`].resolver;

const owner = privateKeyToAccount(`0x${env.SEPOLIA_OWNER_KEY!.replace(/^0x/i, '')}` as Hex);
const agentAddr = config.NETTED_AGENT_ADDRESS as Address;
const sep = createPublicClient({ chain: sepolia, transport: http(config.SEPOLIA_RPC_URL) });
const ownerW = createWalletClient({ account: owner, chain: sepolia, transport: http(config.SEPOLIA_RPC_URL) });

const setText = (args: [Hex, string, string]) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args });
const setAddr = (args: [Hex, bigint, Hex]) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setAddress', args });
const setData = (args: [Hex, string, Hex]) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setData', args });

let spent = 0n;
const eth = (v: bigint) => `${formatEther(v)} ETH`;
async function wait(hash: Hex, label: string) {
  const r = await sep.waitForTransactionReceipt({ hash, retryCount: 0 });
  assert.equal(r.status, 'success', `${label} reverted (${hash})`);
  spent += r.gasUsed * r.effectiveGasPrice;
  if (spent > TOTAL_CAP) throw new Error(`budget cap exceeded after ${label}`);
  console.log(`   ${label}: ${hash} — gas ${r.gasUsed} (cumulative ${eth(spent)})`);
  return r;
}

/** Create (or reuse) a real Hedera account for editor-2; returns its key + evm + accountId. */
async function ensureHederaAccount(): Promise<{ evm: Address; privateKey: string; accountId: string }> {
  if (agents[NEW_LABEL]?.accountId && agents[NEW_LABEL]?.privateKey) {
    console.log(`   editor-2 Hedera account already exists: ${agents[NEW_LABEL].accountId} ${agents[NEW_LABEL].evm}`);
    return agents[NEW_LABEL];
  }
  const signer = PrivateKey.generateECDSA();
  const evm = `0x${signer.publicKey.toEvmAddress()}` as Address;
  const privateKey = `0x${signer.toStringRaw()}`;
  if (!execute) {
    console.log(`   editor-2 Hedera account: WOULD create (ephemeral evm this dry-run ${evm}); real account on --execute`);
    return { evm, privateKey, accountId: 'pending' };
  }
  const client = Client.forTestnet().setOperator(env.DEPLOYER_ACCOUNT_ID!, PrivateKey.fromStringECDSA(env.DEPLOYER_KEY!.replace(/^0x/i, ''))).setMaxAttempts(3);
  const id = TransactionId.generate(env.DEPLOYER_ACCOUNT_ID!);
  const tx = await new AccountCreateTransaction().setTransactionId(id).setECDSAKeyWithAlias(signer)
    .setInitialBalance(new Hbar(2)).setMaxAutomaticTokenAssociations(10).freezeWith(client).sign(signer);
  const receipt = await (await tx.execute(client)).getReceipt(client);
  assert.ok(receipt.accountId, 'account creation returned no id');
  const accountId = receipt.accountId.toString();
  agents[NEW_LABEL] = { role: 'editor', evm, privateKey, accountId };
  writeFileSync(agentsPath, JSON.stringify(agents, null, 2) + '\n', { mode: 0o600 });
  console.log(`   editor-2 Hedera account created: ${accountId} ${evm} (initial 2 ℏ, NOT joined to contract)`);
  client.close();
  return agents[NEW_LABEL];
}

async function main() {
  console.log(`regrow ${PRUNE_LABEL} -> ${NEW_LABEL} — ${execute ? 'EXECUTE' : 'DRY-RUN'}`);
  console.log(`owner ${owner.address} · prune addr ${pruneAddr} · editor resolver ${editorResolver}\n`);

  // --- real Hedera account for editor-2 ---
  console.log('A. editor-2 Hedera account:');
  const acct = await ensureHederaAccount();
  const editor2Evm = acct.evm;
  const signer = privateKeyToAccount(`0x${acct.privateKey.replace(/^0x/i, '')}` as Hex);
  assert.equal(signer.address.toLowerCase(), editor2Evm.toLowerCase(), 'editor-2 key/evm mismatch');

  // --- ENSIP-28 consent, signed by editor-2's own key (off-chain) ---
  const node = namehash(normalize(NAME));
  const consent: Consent = { node, accountChainId: HEDERA_CHAIN_ID, account: editor2Evm, expiresAt: EXPIRES_AT };
  const signature = await signer.signTypedData(consentTypedData(consent, ENS_CHAIN_ID));

  // --- editor-2 resolver records (seeded at initialize) ---
  const dns = dnsEncode(NAME);
  const initCalls: Hex[] = [
    setAddr([dns, BigInt(COIN_TYPE.eth), editor2Evm]),
    setAddr([dns, BigInt(COIN_TYPE.hederaEvm), editor2Evm]),
    setText([dns, ENS_KEYS.member, 'true']),
    setText([dns, ENS_KEYS.role, 'editor']),
    setText([dns, ENS_KEYS.hederaAccount, acct.accountId]),
    setText([dns, ENS_KEYS.capabilities, 'editing']),
    setText([dns, ENS_KEYS.settlementToken, settlement]),
    setText([dns, ENS_KEYS.paymentSchemes, 'netted-iou,exact']),
    setText([dns, ENS_KEYS.contract, contractRec]),
    setText([dns, ENS_KEYS.replaces, PRUNE_LABEL]),
    setText([dns, 'description', `${NEW_LABEL} agent — regrown replacement for ${PRUNE_LABEL}; not yet joined on-chain.`]),
    setData([dns, accountsListKey(HEDERA_CHAIN_ID), encodeAccountsList([editor2Evm])]),
    setData([dns, accountProofKey(HEDERA_CHAIN_ID, editor2Evm), encodeAccountProof(EXPIRES_AT, signature)]),
  ];

  // --- parent fleet/pruned diffs ---
  const csv = (v: string | null | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const curFleet = csv(await sep.getEnsText({ name: normalize(PARENT), key: ENS_KEYS.fleet, universalResolverAddress: UR }));
  const curPruned = csv(await sep.getEnsText({ name: normalize(PARENT), key: ENS_KEYS.pruned, universalResolverAddress: UR }));
  const newFleet = curFleet.map((l) => (l === PRUNE_LABEL ? NEW_LABEL : l));
  const newPruned = [...new Set([...curPruned, PRUNE_LABEL])];
  const parentResolver = await sep.readContract({ address: ENS_SEPOLIA.ethRegistry as Address, abi: REGISTRY_ABI, functionName: 'getResolver', args: [PARENT.split('.')[0]] }) as Address;
  const sub = await sep.readContract({ address: ENS_SEPOLIA.ethRegistry as Address, abi: REGISTRY_ABI, functionName: 'getSubregistry', args: [PARENT.split('.')[0]] }) as Address;
  const salt = perNameSalt('netted.resolver', NAME);
  const predicted = await sep.readContract({ address: FACTORY, abi: VERIFIABLE_FACTORY_ABI, functionName: 'predictProxyAddress', args: [owner.address, salt] });

  console.log('\nB. plan:');
  console.log(`   editor-2 resolver (predicted): ${predicted} (${initCalls.length} records incl ENSIP-28 + netted.replaces=${PRUNE_LABEL})`);
  console.log(`   netted.fleet : ${curFleet.join(',')}  ->  ${newFleet.join(',')}`);
  console.log(`   netted.pruned: ${curPruned.join(',') || '(empty)'}  ->  ${newPruned.join(',')}`);
  console.log(`   ${PRUNE_LABEL}.netted.status -> pruned (on ${editorResolver})`);

  // --- HCS decision (officer identity + reasonHash) ---
  const action = { kind: 'regrow', prune: pruneAddr, prunedLabel: PRUNE_LABEL, label: NEW_LABEL } as const;
  const selected = { id: `regrow-${PRUNE_LABEL}`, action, reason: `Prune ${PRUNE_LABEL} and spawn ${NEW_LABEL} as its replacement under ${PARENT}.` };
  const plan = { kind: 'regrow', subject: pruneAddr, inputs: { prunedLabel: PRUNE_LABEL, newLabel: NEW_LABEL, replaces: PRUNE_LABEL }, candidates: [selected], close: false };
  const { id, decision, reasonHash } = buildDecision({ plan, selected, ts: Math.floor(Date.now() / 1000), policy: 'ai', reason: selected.reason, llm: 'none' });
  console.log(`\nC. decision: id ${id}\n   reasonHash ${reasonHash}`);

  const ownerBal = await sep.getBalance({ address: owner.address });
  const gasPrice = await sep.getGasPrice();
  const projected = (3_000_000n + 300_000n + 220_000n + 200_000n) * gasPrice;
  console.log(`\n   owner balance ${eth(ownerBal)} · projected ${eth(projected)} (cap ${eth(TOTAL_CAP)})`);
  assert.ok(projected <= TOTAL_CAP, 'projected exceeds cap');

  if (!execute) { console.log('\nDRY-RUN complete. (HCS not submitted, no chain writes.)'); return; }
  if (ownerBal < OWNER_FLOOR) throw new Error(`owner balance ${eth(ownerBal)} below 0.03 ETH floor`);

  const topic = config.HCS_TOPIC_ID!, acctId = config.NETTED_AGENT_ACCOUNT_ID!, key = config.NETTED_AGENT_KEY!;
  assert.ok(topic && acctId && key, 'need HCS_TOPIC_ID, NETTED_AGENT_ACCOUNT_ID, NETTED_AGENT_KEY');
  const audit = createAudit(acctId, key, topic);

  console.log('\nD. HCS decision message:');
  const decReceipt = await (await audit.submit(decision))();
  console.log(`   seq=${decReceipt.sequence} tx=${decReceipt.transaction}`);

  const txs: Record<string, string> = {};
  let status = 'ok', error: string | undefined;
  try {
    console.log('\nE. ENS execution (owner-signed, one writer at a time):');
    let resolver = predicted;
    const code = await sep.getCode({ address: predicted });
    if (!code || code === '0x') {
      const initData = encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'initialize', args: [[{ account: owner.address, roleBitmap: RESOLVER_ADMIN_BITMAP }], initCalls] });
      txs.deploy = (await wait(await ownerW.writeContract({ address: FACTORY, abi: VERIFIABLE_FACTORY_ABI, functionName: 'deployProxy', args: [RESOLVER_IMPL, salt, initData] }), 'deploy editor-2 resolver')).transactionHash;
    } else { console.log('   resolver already deployed, reusing'); }
    // grant the agent the 5 setter keys (member posture; relay can sync once editor-2 joins)
    const grantCalls = [ENS_KEYS.status, ENS_KEYS.creditLimit, ENS_KEYS.outstanding, ENS_KEYS.deposit, ENS_KEYS.updatedAt]
      .map((k) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'grantSetterRoles', args: [setText(['0x', k, '']), agentAddr] }));
    txs.grants = (await wait(await ownerW.writeContract({ address: resolver, abi: RESOLVER_ABI, functionName: 'multicall', args: [grantCalls] }), 'grant 5 setter keys to agent')).transactionHash;
    // register the subname
    txs.register = (await wait(await ownerW.writeContract({ address: sub, abi: REGISTRY_ABI, functionName: 'register', args: [NEW_LABEL, owner.address, ZERO, resolver, SUBNAME_ROLE_BITMAP, PARENT_EXPIRY] }), `register ${NEW_LABEL}`)).transactionHash;
    // parent fleet + pruned
    txs.fleet = (await wait(await ownerW.writeContract({ address: parentResolver, abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(PARENT), ENS_KEYS.fleet, newFleet.join(',')] }), 'setText(netted.fleet)')).transactionHash;
    txs.pruned = (await wait(await ownerW.writeContract({ address: parentResolver, abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(PARENT), ENS_KEYS.pruned, newPruned.join(',')] }), 'setText(netted.pruned)')).transactionHash;
    // editor status -> pruned
    txs.editorStatus = (await wait(await ownerW.writeContract({ address: editorResolver, abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(`${PRUNE_LABEL}.${PARENT}`), ENS_KEYS.status, 'pruned'] }), `setText(${PRUNE_LABEL}.netted.status=pruned)`)).transactionHash;
    // record the new resolver in ens-setup.json (data + public)
    for (const p of [setupPath, publicPath]) {
      const j = JSON.parse(readFileSync(p, 'utf8'));
      j.names[NAME] = { resolver, member: true, role: 'editor' };
      writeFileSync(p, JSON.stringify(j, null, 2) + '\n');
    }
  } catch (e) { status = 'reverted'; error = e instanceof Error ? e.message : String(e); }

  console.log('\nF. HCS exec message:');
  const execReceipt = await (await audit.submit(buildExecution({ decisionId: id, reasonHash, status, tx: txs.deploy ?? txs.register, error })))();
  console.log(`   seq=${execReceipt.sequence} status=${status}`);
  if (status !== 'ok') throw new Error(`execution ${status}: ${error}`);

  console.log('\nG. read-back:');
  const listed = decodeAccountsList(await getEnsData(sep, NAME, accountsListKey(HEDERA_CHAIN_ID)));
  const proof = decodeAccountProof(await getEnsData(sep, NAME, accountProofKey(HEDERA_CHAIN_ID, editor2Evm)));
  const replaces = await sep.getEnsText({ name: normalize(NAME), key: ENS_KEYS.replaces, universalResolverAddress: UR });
  const fleetNow = await sep.getEnsText({ name: normalize(PARENT), key: ENS_KEYS.fleet, universalResolverAddress: UR });
  const prunedNow = await sep.getEnsText({ name: normalize(PARENT), key: ENS_KEYS.pruned, universalResolverAddress: UR });
  const editorStatus = await sep.getEnsText({ name: normalize(`${PRUNE_LABEL}.${PARENT}`), key: ENS_KEYS.status, universalResolverAddress: UR });
  console.log(`   ${NAME} accounts[296] -> ${listed[0]}  (expect ${editor2Evm})`);
  console.log(`   ${NAME} proof expiresAt=${proof.expiresAt} sigLen=${(proof.signature.length - 2) / 2}`);
  console.log(`   ${NAME} netted.replaces = ${replaces}`);
  console.log(`   netted.fleet  = ${fleetNow}`);
  console.log(`   netted.pruned = ${prunedNow}`);
  console.log(`   ${PRUNE_LABEL}.netted.status = ${editorStatus}`);
  assert.equal(listed[0]?.toLowerCase(), editor2Evm.toLowerCase(), 'ENSIP-28 listing read-back');
  assert.equal(replaces, PRUNE_LABEL, 'netted.replaces read-back');
  assert.equal(editorStatus, 'pruned', 'editor status read-back');
  assert.ok(fleetNow?.includes(NEW_LABEL) && !fleetNow.split(',').includes(PRUNE_LABEL), 'fleet swap read-back');
  assert.ok(prunedNow?.split(',').includes(PRUNE_LABEL), 'pruned read-back');

  console.log(`\nDone. editor-2 resolver ${predicted}. HCS decision seq ${decReceipt.sequence}, exec seq ${execReceipt.sequence}. Owner spent ${eth(spent)}.`);
  console.log('tx hashes:', JSON.stringify(txs, null, 2));
}

// The Hedera audit SDK client keeps open handles; exit explicitly so the process doesn't hang.
main().then(() => process.exit(0)).catch((err) => { console.error('\nSTOPPED:', err instanceof Error ? err.message : err); process.exit(1); });
