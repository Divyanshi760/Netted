/**
 * ENSIP-28: list each agent name's Hedera EVM account with an EIP-712 consent proof.
 *
 *   node --import tsx scripts/ensip28-consent.ts            # dry-run: sign off-chain, show diff, send nothing
 *   node --import tsx scripts/ensip28-consent.ts --execute  # owner writes the data records via setData
 *
 * Each account's OWN key signs its consent (off-chain, free). The owner then writes two data
 * records per name (accounts[296] listing + the per-account proof) — the agent's 5-key grant is
 * left untouched (owner-written, per the 2026-12-05 decision). Guardrails: 0.05 ETH cap, owner
 * floor 0.03 ETH before owner-signed steps, one writer at a time, no retries, stop on first error.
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
  ENS_CHAIN_ID, ENS_SEPOLIA, RESOLVER_ABI, dnsEncode, getEnsData,
} from '../packages/shared/src/ens.ts';
import {
  consentTypedData, accountsListKey, accountProofKey,
  encodeAccountsList, decodeAccountsList, encodeAccountProof, decodeAccountProof,
  diffDataRecords, type Consent, type RecordWrite,
} from '../packages/shared/src/ensip28.ts';
import { readRootEnv } from './env.js';

const execute = process.argv.includes('--execute');
const TOTAL_CAP = 50_000_000_000_000_000n;    // 0.05 ETH
const OWNER_FLOOR = 30_000_000_000_000_000n;  // 0.03 ETH, before owner-signed steps
const HEDERA_CHAIN_ID = 296n;                 // accountChainId for the listed Hedera EVM accounts
const EXPIRES_AT = BigInt(Math.floor(Date.now() / 1000) + 365 * 24 * 3600); // 1y (< 2y max)

const env = readRootEnv();
const parent = env.ENS_PARENT ?? 'netted.eth';
const setup = JSON.parse(readFileSync(new URL('../data/ens-setup.json', import.meta.url), 'utf8')) as {
  names: Record<string, { resolver: Address }>;
};
const agents = JSON.parse(readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8')) as
  Record<string, { evm: Address; privateKey: string; accountId: string }>;

// Which names get account records, and the key that signs each account's consent.
// (writer -> member-a, analyst -> member-b per the fleet catalog; netted-agent uses NETTED_AGENT_KEY.)
const TARGETS = [
  { label: 'netted-agent', account: env.NETTED_AGENT_ADDRESS as Address, key: env.NETTED_AGENT_KEY! },
  { label: 'writer', account: agents['member-a'].evm, key: agents['member-a'].privateKey },
  { label: 'analyst', account: agents['member-b'].evm, key: agents['member-b'].privateKey },
] as const;

const owner = privateKeyToAccount(`0x${env.SEPOLIA_OWNER_KEY!.replace(/^0x/i, '')}` as Hex);
const sep = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const ownerW = createWalletClient({ account: owner, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });

const dataPath = new URL('../data/ensip28.json', import.meta.url);
type Ensip28Data = Record<string, { account: Address; chainId: number; expiresAt: string; tx?: Hex }>;
const outData: Ensip28Data = existsSync(dataPath) ? JSON.parse(readFileSync(dataPath, 'utf8')) : {};

let spent = 0n;
const eth = (v: bigint) => `${formatEther(v)} ETH`;

async function main() {
  console.log(`ENSIP-28 consent — ${execute ? 'EXECUTE' : 'DRY-RUN'}`);
  console.log(`owner           : ${owner.address}`);
  console.log(`records chainId : ${ENS_CHAIN_ID} (domain) · account chainId: ${HEDERA_CHAIN_ID}`);
  console.log(`expiresAt       : ${EXPIRES_AT} (${new Date(Number(EXPIRES_AT) * 1000).toISOString()})\n`);

  const gasPrice = await sep.getGasPrice();
  const ownerBal = await sep.getBalance({ address: owner.address });
  console.log(`owner balance   : ${eth(ownerBal)}  ·  gas price ${formatEther(gasPrice)} ETH\n`);

  // Build + sign all consents off-chain, diff against current on-chain records.
  const plans: { label: string; fqdn: string; resolver: Address; account: Address; writes: RecordWrite[] }[] = [];
  for (const t of TARGETS) {
    const fqdn = `${t.label}.${parent}`;
    const resolver = setup.names[fqdn]?.resolver;
    assert.ok(resolver, `no resolver for ${fqdn}`);
    const node = namehash(normalize(fqdn));
    const consent: Consent = { node, accountChainId: HEDERA_CHAIN_ID, account: t.account, expiresAt: EXPIRES_AT };
    const typed = consentTypedData(consent, ENS_CHAIN_ID);
    const signer = privateKeyToAccount(`0x${t.key.replace(/^0x/i, '')}` as Hex);
    assert.equal(signer.address.toLowerCase(), t.account.toLowerCase(), `${t.label}: key does not match listed account`);
    const signature = await signer.signTypedData(typed);           // OFF-CHAIN, free
    const recovered = await recoverTypedDataAddress({ ...typed, signature });
    assert.equal(recovered.toLowerCase(), t.account.toLowerCase(), `${t.label}: consent does not self-verify`);

    const listKey = accountsListKey(HEDERA_CHAIN_ID);
    const proofKey = accountProofKey(HEDERA_CHAIN_ID, t.account);
    const desired: RecordWrite[] = [
      { key: listKey, value: encodeAccountsList([t.account]) },
      { key: proofKey, value: encodeAccountProof(EXPIRES_AT, signature) },
    ];
    const current = {
      [listKey]: await getEnsData(sep, fqdn, listKey),
      [proofKey]: await getEnsData(sep, fqdn, proofKey),
    };
    const writes = diffDataRecords(current, desired);
    console.log(`${fqdn}`);
    console.log(`   account ${t.account} (signed by its own key ✓)`);
    console.log(`   ${listKey}  -> ${desired[0].value}`);
    console.log(`   ${proofKey.slice(0, 32)}…  -> expiresAt+sig (${desired[1].value.length / 2 - 1} bytes)`);
    console.log(`   ${writes.length === 0 ? 'up-to-date, nothing to write' : `${writes.length} record(s) to write`}`);
    plans.push({ label: t.label, fqdn, resolver, account: t.account, writes });
  }

  const pending = plans.filter((p) => p.writes.length > 0);
  const projected = BigInt(pending.length) * 160_000n * gasPrice; // ~2 setData/name in one multicall
  console.log(`\nprojected cost: ${eth(projected)} (cap ${eth(TOTAL_CAP)})`);
  assert.ok(spent + projected <= TOTAL_CAP, 'projected cost exceeds the 0.05 ETH cap');

  if (!execute) { console.log('\nDRY-RUN complete. Re-run with --execute to write the records.'); return; }
  if (pending.length === 0) { console.log('\nAll records already up-to-date. Nothing to send.'); return; }

  if (ownerBal < OWNER_FLOOR) {
    throw new Error(`owner balance ${eth(ownerBal)} is below the 0.03 ETH floor — stopping before owner-signed writes`);
  }

  console.log('\nWriting (owner, one name at a time):');
  for (const p of pending) {
    const calls = p.writes.map((w) =>
      encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setData', args: [dnsEncode(p.fqdn), w.key, w.value] }));
    const gas = await sep.estimateContractGas({
      account: owner, address: p.resolver, abi: RESOLVER_ABI, functionName: 'multicall', args: [calls],
    });
    if (spent + gas * gasPrice > TOTAL_CAP) throw new Error(`budget cap would be exceeded by ${p.fqdn}`);
    const hash = await ownerW.writeContract({
      address: p.resolver, abi: RESOLVER_ABI, functionName: 'multicall', args: [calls],
    });
    const receipt = await sep.waitForTransactionReceipt({ hash, retryCount: 0 });
    assert.equal(receipt.status, 'success', `${p.fqdn} multicall reverted`);
    spent += receipt.gasUsed * receipt.effectiveGasPrice;
    console.log(`   ${p.fqdn}: ${hash} — ${p.writes.length} setData, gas ${receipt.gasUsed} (cumulative ${eth(spent)})`);
    outData[p.fqdn] = { account: p.account, chainId: Number(HEDERA_CHAIN_ID), expiresAt: EXPIRES_AT.toString(), tx: hash };
    writeFileSync(dataPath, JSON.stringify(outData, null, 2) + '\n');
  }

  // Read-back + full ENSIP-28 verification (ecrecover, since Hedera ECDSA accounts have no code).
  console.log('\nRead-back + verify (Universal Resolver):');
  for (const p of plans) {
    const listKey = accountsListKey(HEDERA_CHAIN_ID);
    const listed = decodeAccountsList(await getEnsData(sep, p.fqdn, listKey));
    assert.deepEqual(listed.map((a) => a.toLowerCase()), [p.account.toLowerCase()], `${p.fqdn} listing`);
    const { expiresAt, signature } = decodeAccountProof(await getEnsData(sep, p.fqdn, accountProofKey(HEDERA_CHAIN_ID, p.account)));
    const consent: Consent = { node: namehash(normalize(p.fqdn)), accountChainId: HEDERA_CHAIN_ID, account: p.account, expiresAt };
    const recovered = await recoverTypedDataAddress({ ...consentTypedData(consent, ENS_CHAIN_ID), signature });
    const ok = recovered.toLowerCase() === p.account.toLowerCase() && expiresAt === EXPIRES_AT;
    console.log(`   ${p.fqdn}: listed ${listed[0]}, proof recovers to ${recovered} — ${ok ? 'VERIFIED' : 'FAIL'}`);
    assert.ok(ok, `${p.fqdn} read-back verification failed`);
  }
  console.log(`\nDone. Total spent: ${eth(spent)}`);
}

main().catch((err) => { console.error('\nSTOPPED:', err instanceof Error ? err.message : err); process.exit(1); });
