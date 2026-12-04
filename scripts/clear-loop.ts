import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, defineChain, http, keccak256, toHex, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { nettedAbi } from '../packages/shared/abis/Netted.ts';
import { IOU_AUTH_TYPES, NETTED_EIP712_NAME, NETTED_EIP712_VERSION } from '../packages/shared/src/eip712.ts';
import { bestClearing, buildGraph, validateClearing, type IOURef, type ValidationIOU } from '../packages/graph/dist/index.js';
import { readRootEnv } from './env.js';

const AMOUNT = 1_000_000n; // 1 LUSD (6 decimals)
const DUE_IN = 300; // seconds
const ISSUE_GAS = 1_200_000n;
const CLEAR_GAS = 2_000_000n;
const FINALIZE_WINDOW = 15;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowSec = () => Math.floor(Date.now() / 1000);
const hs = (h: string) => `https://hashscan.io/testnet/transaction/${h}`;

interface Agent { accountId: string; evm: Hex; privateKey: Hex; }

async function main() {
  const env = readRootEnv();
  const netted = env.NETTED_CONTRACT! as Hex;
  const rpcUrl = env.HEDERA_RPC_URL || 'https://testnet.hashio.io/api';
  const agents = JSON.parse(readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8')) as Record<string, Agent>;

  const chain = defineChain({
    id: 296,
    name: 'Hedera Testnet',
    nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const pub = createPublicClient({ chain, transport: http(rpcUrl) });
  const domain = { name: NETTED_EIP712_NAME, version: NETTED_EIP712_VERSION, chainId: 296, verifyingContract: netted } as const;

  const submitter = createWalletClient({ account: privateKeyToAccount(`0x${env.DEPLOYER_KEY!.replace(/^0x/i, '')}` as Hex), chain, transport: http(rpcUrl) });
  const wallet = (pk: Hex) => createWalletClient({ account: privateKeyToAccount(pk), chain, transport: http(rpcUrl) });

  // clearSafetySec is the contract's clearing cutoff margin; read it live so the graph
  // cutoff and local validation never drift from the on-chain _check. Index 17 in Params.
  const paramsRaw = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'params' }) as Record<string, bigint> & bigint[];
  const clearSafety = Number(paramsRaw.clearSafetySec ?? paramsRaw[17]);

  // 1. Issue the three-party loop: a -> b -> c -> a, each owes the next AMOUNT.
  const cycle: [string, string][] = [['member-a', 'member-b'], ['member-b', 'member-c'], ['member-c', 'member-a']];
  const dueAt = BigInt(nowSec() + DUE_IN);
  const expiry = BigInt(nowSec() + 600);

  for (const [debtorName, creditorName] of cycle) {
    const debtor = agents[debtorName];
    const creditor = agents[creditorName];
    const nonce = BigInt(Date.now()) * 1000n + BigInt(cycle.findIndex((c) => c[0] === debtorName));
    const refHash = keccak256(toHex(`loop:${debtor.evm}->${creditor.evm}:${nonce}`));
    const auth = { debtor: debtor.evm, creditor: creditor.evm, amount: AMOUNT, dueAt, refHash, nonce, expiry } as const;

    const signature = await wallet(debtor.privateKey).signTypedData({ domain, types: IOU_AUTH_TYPES, primaryType: 'IOUAuth', message: auth });
    const hash = await submitter.writeContract({ address: netted, abi: nettedAbi, functionName: 'issueIOU', args: [auth, signature], gas: ISSUE_GAS });
    const rc = await pub.waitForTransactionReceipt({ hash });
    assert.equal(rc.status, 'success', `issueIOU ${debtorName}->${creditorName} reverted`);
    console.log(`IOU ${debtorName} -> ${creditorName} (${AMOUNT}) issued: ${hash}`);
  }

  // 2. Snapshot open IOUs and compute the best clearing.
  const count = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'iouCount' }) as bigint;
  const raw = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'getIOUs', args: [1n, count] }) as Array<{
    id: bigint; debtor: Hex; creditor: Hex; remaining: bigint; createdAt: bigint; dueAt: bigint; state: number; senior: boolean;
  }>;
  const open = raw.filter((i) => i.state === 1 && !i.senior);
  const refs: IOURef[] = open.map((i) => ({ id: i.id, debtor: i.debtor, creditor: i.creditor, remaining: i.remaining, createdAt: Number(i.createdAt), dueAt: Number(i.dueAt) }));
  const iouMap = new Map(refs.map((r) => [r.id, r]));

  // 3. Pick a round with enough time left to land the proposal before it ends.
  let roundId: bigint;
  let roundEnd: number;
  for (;;) {
    roundId = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'currentRoundId' }) as bigint;
    const [, end] = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'roundWindow', args: [roundId] }) as [bigint, bigint];
    roundEnd = Number(end);
    const left = roundEnd - nowSec();
    if (left >= 14) break;
    console.log(`round ${roundId}: only ${left}s left, waiting for next round...`);
    await sleep((left + 2) * 1000);
  }

  const graph = buildGraph(refs, nowSec(), { roundEndSec: roundEnd, safetySec: clearSafety });
  const result = bestClearing(graph, iouMap);
  assert.ok(result.score > 0n, 'no clearing found');
  console.log(`strategy ${result.strategy}, score ${result.score}, reductions ${JSON.stringify(result.reductions.map((r) => [Number(r.iouId), Number(r.amount)]))}`);

  const vmap = new Map<bigint, ValidationIOU>(refs.map((r) => [r.id, { ...r, state: 'Open', senior: false }]));
  const local = validateClearing(result.reductions, vmap, roundEnd, clearSafety, new Set());
  assert.ok(local.ok, `local validation failed: ${local.ok ? '' : local.error}`);

  // 4. Propose in round N (must still be the current round when it lands).
  const solver = wallet(agents['solver-a'].privateKey);
  const reds = result.reductions;
  const proposeHash = await solver.writeContract({ address: netted, abi: nettedAbi, functionName: 'proposeClearing', args: [roundId, reds], gas: CLEAR_GAS });
  assert.equal((await pub.waitForTransactionReceipt({ hash: proposeHash })).status, 'success', 'proposeClearing reverted');
  console.log(`proposed round ${roundId}: ${proposeHash}`);

  // 5. Wait for round N to end, then finalize within the 15s window.
  for (;;) {
    const cur = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'currentRoundId' }) as bigint;
    if (cur > roundId) break;
    await sleep(2000);
  }
  assert.ok(nowSec() < roundEnd + FINALIZE_WINDOW - 3, 'missed the finalize window');
  const finalizeHash = await solver.writeContract({ address: netted, abi: nettedAbi, functionName: 'finalizeRound', args: [roundId, reds], gas: CLEAR_GAS });
  assert.equal((await pub.waitForTransactionReceipt({ hash: finalizeHash })).status, 'success', 'finalizeRound reverted');
  console.log(`finalized round ${roundId}: ${finalizeHash}`);

  // 6. Verify the loop cleared.
  const after = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'getIOUs', args: [1n, count] }) as Array<{ id: bigint; remaining: bigint; state: number }>;
  const cleared = after.filter((i) => i.state === 3).length;
  console.log(`\nIOU states after finalize:`, after.map((i) => `#${i.id}:state=${i.state},rem=${i.remaining}`).join('  '));

  const out = {
    roundId: roundId.toString(),
    score: result.score.toString(),
    strategy: result.strategy,
    proposeTx: hs(proposeHash),
    finalizeTx: hs(finalizeHash),
    clearedCount: cleared,
  };
  writeFileSync(new URL('../data/loop-result.json', import.meta.url), JSON.stringify(out, null, 2) + '\n', { mode: 0o600 });
  console.log('\n=== three-party loop cleared ===');
  console.log('propose: ', out.proposeTx);
  console.log('finalize:', out.finalizeTx);
  console.log(`cleared ${cleared}/${open.length} IOUs, score ${result.score} base units`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
