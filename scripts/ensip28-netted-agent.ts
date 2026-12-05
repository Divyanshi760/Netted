/**
 * ENSIP-28 for netted-agent: list its operator account on BOTH chains it works on — Sepolia
 * (11155111) and Hedera EVM (296) — with an EIP-712 consent signed by that account's own key
 * (NETTED_AGENT_KEY, same key on both chains). 1-year expiry. Owner writes the data records via
 * setData on the (redeployed) resolver, which now carries SET_DATA.
 *
 *   node --import tsx scripts/ensip28-netted-agent.ts            # dry-run
 *   node --import tsx scripts/ensip28-netted-agent.ts --execute  # owner writes the records
 *
 * Guardrails: 0.05 ETH cap, owner floor 0.03 ETH, one writer at a time, no retries, stop on error.
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, encodeFunctionData, formatEther, http,
  recoverTypedDataAddress, type Address, type Hex,
} from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { namehash, normalize } from 'viem/ens';
import {
  ENS_CHAIN_ID, ENS_SEPOLIA, REGISTRY_ABI, RESOLVER_ABI, dnsEncode, getEnsData,
} from '../packages/shared/src/ens.ts';
import {
  consentTypedData, accountsListKey, accountProofKey,
  encodeAccountsList, decodeAccountsList, encodeAccountProof, decodeAccountProof,
  diffDataRecords, type Consent, type RecordWrite,
} from '../packages/shared/src/ensip28.ts';
import { readRootEnv } from './env.js';

const execute = process.argv.includes('--execute');
const TOTAL_CAP = 50_000_000_000_000_000n;
const OWNER_FLOOR = 30_000_000_000_000_000n;
const CHAIN_IDS = [11155111n, 296n] as const; // Sepolia + Hedera EVM
const EXPIRES_AT = BigInt(Math.floor(Date.now() / 1000) + 365 * 24 * 3600);

const env = readRootEnv();
const PARENT = env.ENS_PARENT ?? 'netted.eth';
const LABEL = 'netted-agent';
const NAME = `${LABEL}.${PARENT}`;
const account = env.NETTED_AGENT_ADDRESS! as Address;
const node = namehash(normalize(NAME));

const owner = privateKeyToAccount(`0x${env.SEPOLIA_OWNER_KEY!.replace(/^0x/i, '')}` as Hex);
const signer = privateKeyToAccount(`0x${env.NETTED_AGENT_KEY!.replace(/^0x/i, '')}` as Hex);
const sep = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const ownerW = createWalletClient({ account: owner, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });

const dataPath = new URL('../data/ensip28.json', import.meta.url);
const outData: Record<string, unknown> = existsSync(dataPath) ? JSON.parse(readFileSync(dataPath, 'utf8')) : {};

let spent = 0n;
const eth = (v: bigint) => `${formatEther(v)} ETH`;

async function main() {
  console.log(`ENSIP-28 netted-agent (two chains) — ${execute ? 'EXECUTE' : 'DRY-RUN'}`);
  assert.equal(signer.address.toLowerCase(), account.toLowerCase(), 'NETTED_AGENT_KEY does not match NETTED_AGENT_ADDRESS');
  console.log(`account ${account} · chains ${CHAIN_IDS.join(', ')} · expiresAt ${EXPIRES_AT}\n`);

  const sub = await sep.readContract({ address: ENS_SEPOLIA.ethRegistry as Address, abi: REGISTRY_ABI, functionName: 'getSubregistry', args: [PARENT.split('.')[0]] }) as Address;
  const resolver = await sep.readContract({ address: sub, abi: REGISTRY_ABI, functionName: 'getResolver', args: [LABEL] }) as Address;
  console.log(`resolver (live): ${resolver}`);

  const desired: RecordWrite[] = [];
  const proofs: { chainId: bigint; signature: Hex }[] = [];
  for (const chainId of CHAIN_IDS) {
    const consent: Consent = { node, accountChainId: chainId, account, expiresAt: EXPIRES_AT };
    const typed = consentTypedData(consent, ENS_CHAIN_ID);
    const signature = await signer.signTypedData(typed);                       // OFF-CHAIN
    const recovered = await recoverTypedDataAddress({ ...typed, signature });   // self-check (ecrecover)
    assert.equal(recovered.toLowerCase(), account.toLowerCase(), `chain ${chainId}: consent does not self-verify`);
    desired.push({ key: accountsListKey(chainId), value: encodeAccountsList([account]) });
    desired.push({ key: accountProofKey(chainId, account), value: encodeAccountProof(EXPIRES_AT, signature) });
    proofs.push({ chainId, signature });
    console.log(`   chain ${chainId}: consent signed ✓  ${accountsListKey(chainId)} + proof`);
  }

  const current: Record<string, Hex> = {};
  for (const d of desired) current[d.key] = await getEnsData(sep, NAME, d.key);
  const writes = diffDataRecords(current, desired);
  console.log(`\n${writes.length}/${desired.length} record(s) need writing`);

  const gasPrice = await sep.getGasPrice();
  const ownerBal = await sep.getBalance({ address: owner.address });
  const projected = writes.length ? 260_000n * gasPrice : 0n;
  console.log(`owner balance ${eth(ownerBal)} · projected ${eth(projected)} (cap ${eth(TOTAL_CAP)})`);
  assert.ok(projected <= TOTAL_CAP, 'projected cost exceeds cap');

  if (!execute) { console.log('\nDRY-RUN complete.'); return; }
  if (writes.length === 0) { console.log('\nAlready up-to-date.'); return; }
  if (ownerBal < OWNER_FLOOR) throw new Error(`owner balance ${eth(ownerBal)} below 0.03 ETH floor`);

  console.log('\nWriting (owner, single multicall):');
  const calls = writes.map((w) => encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setData', args: [dnsEncode(NAME), w.key, w.value] }));
  const hash = await ownerW.writeContract({ address: resolver, abi: RESOLVER_ABI, functionName: 'multicall', args: [calls] });
  const r = await sep.waitForTransactionReceipt({ hash, retryCount: 0 });
  assert.equal(r.status, 'success', `multicall reverted (${hash})`);
  spent += r.gasUsed * r.effectiveGasPrice;
  console.log(`   ${hash} — ${writes.length} setData, gas ${r.gasUsed} (${eth(spent)})`);

  console.log('\nRead-back + verify (ecrecover):');
  for (const chainId of CHAIN_IDS) {
    const listed = decodeAccountsList(await getEnsData(sep, NAME, accountsListKey(chainId)));
    assert.deepEqual(listed.map((a) => a.toLowerCase()), [account.toLowerCase()], `chain ${chainId} listing`);
    const { expiresAt, signature } = decodeAccountProof(await getEnsData(sep, NAME, accountProofKey(chainId, account)));
    const consent: Consent = { node, accountChainId: chainId, account, expiresAt };
    const recovered = await recoverTypedDataAddress({ ...consentTypedData(consent, ENS_CHAIN_ID), signature });
    const ok = recovered.toLowerCase() === account.toLowerCase() && expiresAt === EXPIRES_AT;
    console.log(`   accounts[${chainId}] -> ${listed[0]}; proof recovers ${recovered} — ${ok ? 'VERIFIED' : 'FAIL'}`);
    assert.ok(ok, `chain ${chainId} verification failed`);
  }

  outData[NAME] = { account, chainIds: CHAIN_IDS.map(Number), expiresAt: EXPIRES_AT.toString(), tx: hash };
  writeFileSync(dataPath, JSON.stringify(outData, null, 2) + '\n');
  console.log(`\nDone. Total spent: ${eth(spent)}`);
}

main().catch((err) => { console.error('\nSTOPPED:', err instanceof Error ? err.message : err); process.exit(1); });
