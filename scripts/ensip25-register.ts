/**
 * ENSIP-25: register fleet agents on the ERC-8004 IdentityRegistry (Sepolia) and set the
 * `agent-registration[<registry>][<agentId>]` verification record on each name's resolver.
 *
 *   node --import tsx scripts/ensip25-register.ts            # dry-run: read-only preflight, sends nothing
 *   node --import tsx scripts/ensip25-register.ts --execute  # send txs (agent registers, owner writes records)
 *
 * Guardrails (per the 2026-12-05 approval): 0.05 ETH hard cap across both keys, owner balance
 * must be >= 0.03 ETH before any owner-signed step, one writer at a time, NO retries, stop at
 * the first unexpected error. The agent key signs register(); the owner key writes the records.
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, decodeEventLog, formatEther, http,
  type Address, type Hex,
} from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { normalize } from 'viem/ens';
import {
  ENS_CHAIN_ID, ENS_SEPOLIA, RESOLVER_ABI,
  ERC8004_IDENTITY_REGISTRY_SEPOLIA, erc7930, agentRegistrationKey, dnsEncode,
} from '../packages/shared/src/ens.ts';
import { IDENTITY_REGISTRY_ABI } from '../packages/shared/src/erc8004.ts';
import { readRootEnv } from './env.js';

const execute = process.argv.includes('--execute');
const TOTAL_CAP = 50_000_000_000_000_000n;   // 0.05 ETH, across both keys
const OWNER_FLOOR = 30_000_000_000_000_000n;  // 0.03 ETH, checked before owner-signed steps
const NAMES = ['netted-agent', 'writer', 'analyst'] as const;

const env = readRootEnv();
const parent = env.ENS_PARENT ?? 'netted.eth';
const registry = (env.ERC8004_IDENTITY_REGISTRY ?? ERC8004_IDENTITY_REGISTRY_SEPOLIA) as Address;
const registry7930 = erc7930(ENS_CHAIN_ID, registry);

const setup = JSON.parse(readFileSync(new URL('../data/ens-setup.json', import.meta.url), 'utf8')) as {
  names: Record<string, { resolver: Address }>;
};

// Persisted agentIds — makes this script idempotent: a re-run reuses an already-minted id
// (NEVER re-registers, which would mint a duplicate) and only writes missing records.
const dataPath = new URL('../data/erc8004.json', import.meta.url);
type Erc8004Data = {
  registry: Address; registry7930: Hex; chainId: number;
  agents: Record<string, { agentId: string; registerTx?: Hex; recordTx?: Hex }>;
};
const data: Erc8004Data = existsSync(dataPath)
  ? JSON.parse(readFileSync(dataPath, 'utf8'))
  : { registry, registry7930, chainId: ENS_CHAIN_ID, agents: {} };
const persist = () => writeFileSync(dataPath, JSON.stringify(data, null, 2) + '\n');

const owner = privateKeyToAccount(`0x${env.SEPOLIA_OWNER_KEY!.replace(/^0x/i, '')}` as Hex);
const agent = privateKeyToAccount(`0x${env.NETTED_AGENT_KEY!.replace(/^0x/i, '')}` as Hex);
const sep = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const ownerW = createWalletClient({ account: owner, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const agentW = createWalletClient({ account: agent, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });

let spent = 0n; // cumulative gas cost actually paid, across both keys
const eth = (v: bigint) => `${formatEther(v)} ETH`;

function guardBudget(estimate: bigint, label: string) {
  if (spent + estimate > TOTAL_CAP) {
    throw new Error(`budget cap would be exceeded by "${label}": spent ${eth(spent)} + est ${eth(estimate)} > cap ${eth(TOTAL_CAP)}`);
  }
}

async function sendAndCharge(hash: Hex, label: string) {
  // No retry: a single wait; a revert or timeout throws and the script stops.
  const receipt = await sep.waitForTransactionReceipt({ hash, retryCount: 0 });
  const cost = receipt.gasUsed * receipt.effectiveGasPrice;
  spent += cost;
  assert.equal(receipt.status, 'success', `tx ${hash} for "${label}" reverted`);
  console.log(`   ${label}: ${hash} — gas ${receipt.gasUsed} @ ${formatEther(receipt.effectiveGasPrice)} = ${eth(cost)} (cumulative ${eth(spent)})`);
  return receipt;
}

async function main() {
  console.log(`ENSIP-25 register — ${execute ? 'EXECUTE' : 'DRY-RUN'}`);
  console.log(`registry        : ${registry}`);
  console.log(`registry (7930) : ${registry7930}`);
  console.log(`owner           : ${owner.address}`);
  console.log(`agent           : ${agent.address}`);

  // ---- Preflight (read-only) ----
  const gasPrice = await sep.getGasPrice();
  const [ownerBal, agentBal, code] = await Promise.all([
    sep.getBalance({ address: owner.address }),
    sep.getBalance({ address: agent.address }),
    sep.getCode({ address: registry }),
  ]);
  console.log(`\nowner balance   : ${eth(ownerBal)}`);
  console.log(`agent balance   : ${eth(agentBal)}`);
  console.log(`gas price       : ${formatEther(gasPrice)} ETH`);
  assert.ok(code && code !== '0x', `no contract code at registry ${registry} — wrong address or wrong chain`);

  // Verify the register(string) ABI against the deployed contract by simulating from the agent.
  console.log('\nsimulating register() to verify ABI + predict agentId (no state change):');
  const plans: { name: string; fqdn: string; resolver: Address; agentURI: string; registerGas: bigint }[] = [];
  for (const name of NAMES) {
    const fqdn = `${name}.${parent}`;
    const resolver = setup.names[fqdn]?.resolver;
    assert.ok(resolver, `no resolver recorded for ${fqdn} in data/ens-setup.json`);
    const agentURI = fqdn; // the ENS name is the agent's identifier; A2A endpoint record comes later
    const { result: predictedId } = await sep.simulateContract({
      account: agent, address: registry, abi: IDENTITY_REGISTRY_ABI,
      functionName: 'register', args: [agentURI],
    });
    const registerGas = await sep.estimateContractGas({
      account: agent, address: registry, abi: IDENTITY_REGISTRY_ABI,
      functionName: 'register', args: [agentURI],
    });
    console.log(`   ${fqdn}: resolver ${resolver}, agentURI "${agentURI}", predicted agentId ${predictedId}, ~${registerGas} gas`);
    plans.push({ name, fqdn, resolver, agentURI, registerGas });
  }

  const projected = plans.reduce((s, p) => s + p.registerGas * gasPrice, 0n) + BigInt(plans.length) * 80_000n * gasPrice;
  console.log(`\nprojected total cost (register x${plans.length} + ~80k/record x${plans.length}): ${eth(projected)} (cap ${eth(TOTAL_CAP)})`);
  assert.ok(projected <= TOTAL_CAP, 'projected cost exceeds the 0.05 ETH cap — aborting');

  if (!execute) {
    console.log('\nDRY-RUN complete. Re-run with --execute to send. (predicted agentIds collide in dry-run because simulate does not commit state; real ids are read from receipts.)');
    return;
  }

  // ---- Phase 1: agent registers each name (one writer at a time, no retries) ----
  assert.ok(agentBal > projected, `agent balance ${eth(agentBal)} too low for registrations`);
  console.log('\nPhase 1 — agent registers (ERC-8004):');
  const assigned: { fqdn: string; resolver: Address; agentId: bigint }[] = [];
  for (const p of plans) {
    const prior = data.agents[p.fqdn]?.agentId;
    if (prior) {
      console.log(`   register ${p.fqdn}: already registered as agentId ${prior} — skipping (idempotent)`);
      assigned.push({ fqdn: p.fqdn, resolver: p.resolver, agentId: BigInt(prior) });
      continue;
    }
    guardBudget(p.registerGas * gasPrice, `register ${p.fqdn}`);
    const hash = await agentW.writeContract({
      address: registry, abi: IDENTITY_REGISTRY_ABI, functionName: 'register', args: [p.agentURI],
    });
    const receipt = await sendAndCharge(hash, `register ${p.fqdn}`);
    let agentId: bigint | undefined;
    for (const log of receipt.logs) {
      try {
        const ev = decodeEventLog({ abi: IDENTITY_REGISTRY_ABI, data: log.data, topics: log.topics });
        if (ev.eventName === 'Registered') { agentId = (ev.args as { agentId: bigint }).agentId; break; }
      } catch { /* not our event */ }
    }
    assert.ok(agentId !== undefined, `could not read agentId from Registered event for ${p.fqdn}`);
    console.log(`     -> agentId ${agentId}`);
    data.agents[p.fqdn] = { agentId: agentId.toString(), registerTx: hash };
    persist(); // write immediately so a mint is never lost even if a later step throws
    assigned.push({ fqdn: p.fqdn, resolver: p.resolver, agentId });
  }

  // ---- Phase 2: owner writes the ENSIP-25 record on each resolver ----
  const ownerBalNow = await sep.getBalance({ address: owner.address });
  console.log(`\nowner balance before owner-signed steps: ${eth(ownerBalNow)}`);
  if (ownerBalNow < OWNER_FLOOR) {
    throw new Error(`owner balance ${eth(ownerBalNow)} is below the 0.03 ETH floor — stopping before owner-signed record writes (registrations above already landed; re-run after topping up to write records)`);
  }
  console.log('Phase 2 — owner writes agent-registration records:');
  const records: { fqdn: string; key: string }[] = [];
  for (const a of assigned) {
    const key = agentRegistrationKey(registry7930, a.agentId);
    const gas = await sep.estimateContractGas({
      account: owner, address: a.resolver, abi: RESOLVER_ABI,
      functionName: 'setText', args: [dnsEncode(a.fqdn), key, '1'],
    });
    guardBudget(gas * gasPrice, `setText ${a.fqdn}`);
    const hash = await ownerW.writeContract({
      address: a.resolver, abi: RESOLVER_ABI, functionName: 'setText', args: [dnsEncode(a.fqdn), key, '1'],
    });
    await sendAndCharge(hash, `setText ${a.fqdn} [${key}]`);
    if (data.agents[a.fqdn]) { data.agents[a.fqdn].recordTx = hash; persist(); }
    records.push({ fqdn: a.fqdn, key });
  }

  // ---- Read-back through the Universal Resolver ----
  console.log('\nRead-back (Universal Resolver):');
  for (const r of records) {
    const value = await sep.getEnsText({
      name: normalize(r.fqdn), key: r.key, universalResolverAddress: ENS_SEPOLIA.universalResolver as Address,
    });
    console.log(`   ${r.fqdn}  ${r.key} = ${JSON.stringify(value)}  ${value === '1' ? 'OK' : 'MISMATCH'}`);
    assert.equal(value, '1', `read-back mismatch for ${r.fqdn}`);
  }
  console.log(`\nDone. Total spent across both keys: ${eth(spent)}`);
}

main().catch((err) => { console.error('\nSTOPPED:', err instanceof Error ? err.message : err); process.exit(1); });
