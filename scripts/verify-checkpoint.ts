import { createPublicClient, erc20Abi, http, type Hex } from 'viem';
import { readFileSync } from 'node:fs';
import { nettedAbi } from '../packages/shared/abis/Netted.ts';
import { buildGraph, bestClearing, greedyLong, greedyShort, type IOURef } from '../packages/graph/dist/index.js';
import { readRootEnv } from './env.js';

const MIRROR = 'https://testnet.mirrornode.hedera.com';
const env = readRootEnv();
const net = env.NETTED_CONTRACT! as Hex;
const lusdEvm = env.LUSD_EVM! as Hex;
const pub = createPublicClient({ transport: http(env.HEDERA_RPC_URL || 'https://testnet.hashio.io/api') });
const agents = JSON.parse(readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8')) as Record<string, { evm: Hex }>;

async function txInfo(hash: string) {
  const r = await fetch(`${MIRROR}/api/v1/contracts/results/${hash}`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  return r ? { result: r.result, to: r.to, errorMessage: r.error_message } : null;
}

async function main() {
  console.log('=== 1. checkpoint transactions (mirror) ===');
  for (const [label, hash] of [
    ['propose ', '0x108483f5a990939a1edf9818143d0280bfe4dea8dc7c5d642b92f72e5b55671b'],
    ['finalize', '0x75a98b0c9d5df5284612e97316187203e94d50249bc32f418c1461c7bdc3ab2c'],
  ]) {
    const i = await txInfo(hash);
    console.log(`${label}: result=${i?.result} to=${i?.to} err=${i?.errorMessage ?? 'none'}`);
  }

  console.log('\n=== 2. member-a calls to Netted (earliest = join) ===');
  const aEvm = agents['member-a'].evm.toLowerCase();
  const res = await fetch(`${MIRROR}/api/v1/contracts/${net}/results?from=${aEvm}&order=asc&limit=10`).then((x) => x.json());
  for (const r of res.results ?? []) {
    console.log(`  ${new Date(Number(r.timestamp.split('.')[0]) * 1000).toISOString()}  ${r.hash}  result=${r.result}`);
  }

  console.log('\n=== 3. on-chain IOU states (expect state=3 Cleared, remaining=0) ===');
  for (const id of [1n, 2n, 3n]) {
    const iou = await pub.readContract({ address: net, abi: nettedAbi, functionName: 'getIOU', args: [id] }) as { debtor: Hex; creditor: Hex; original: bigint; remaining: bigint; state: number };
    console.log(`  IOU #${id}: ${iou.debtor.slice(0, 8)}->${iou.creditor.slice(0, 8)} original=${iou.original} remaining=${iou.remaining} state=${iou.state}`);
  }

  console.log('\n=== 4. member LUSD balances (expect 2000000 each, unchanged by clearing) ===');
  for (const name of ['member-a', 'member-b', 'member-c', 'member-d']) {
    const bal = await pub.readContract({ address: lusdEvm, abi: erc20Abi, functionName: 'balanceOf', args: [agents[name].evm] }) as bigint;
    console.log(`  ${name}: ${bal}`);
  }

  console.log('\n=== 5. independent hand-check (NOT in fixtures) ===');
  const A = `0x${'1'.padStart(40, '0')}` as Hex, B = `0x${'2'.padStart(40, '0')}` as Hex, C = `0x${'3'.padStart(40, '0')}` as Hex;
  const list: IOURef[] = [
    { id: 1n, debtor: A, creditor: B, remaining: 8n, createdAt: 0, dueAt: 9999 },
    { id: 2n, debtor: B, creditor: A, remaining: 3n, createdAt: 0, dueAt: 9999 },
    { id: 3n, debtor: B, creditor: C, remaining: 8n, createdAt: 0, dueAt: 9999 },
    { id: 4n, debtor: C, creditor: A, remaining: 8n, createdAt: 0, dueAt: 9999 },
  ];
  const g = buildGraph(list, 0, { roundEndSec: 0, safetySec: 0 });
  const m = new Map(list.map((x) => [x.id, x]));
  const long = greedyLong(g, m), short = greedyShort(g, m), best = bestClearing(g, m);
  console.log('  greedy-long :', long.score, JSON.stringify(long.reductions.map((r) => [Number(r.iouId), Number(r.amount)])));
  console.log('  greedy-short:', short.score, JSON.stringify(short.reductions.map((r) => [Number(r.iouId), Number(r.amount)])));
  console.log('  bestClearing:', best.score, '(expect long=24; short=21)');
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
