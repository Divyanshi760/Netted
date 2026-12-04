import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { keccak256, parseEventLogs, toHex, type Hex } from 'viem';
import { makeTestnet } from './testnet.js';
import { prepareAnalysisPurchase } from './buy-analysis.js';

const testnet = makeTestnet();
const { contract, read, publicClient, agents, balance, issue } = testnet;
const withPurchase = process.argv.includes('--purchase');
const buyer = agents['member-a'];
const sale = withPurchase ? await prepareAnalysisPurchase(testnet, buyer) : undefined;
const creditor = sale?.creditor ?? agents['member-b'];
const third = ['member-c', 'member-d'].map((label) => agents[label])
  .find((agent) => agent.evm.toLowerCase() !== creditor.evm.toLowerCase())!;
const members = [buyer, creditor, third];
const amount = 1_000_000n;
const solverDir = new URL('../services/solver/', import.meta.url);
const hashscan = (hash: string) => `https://hashscan.io/testnet/transaction/${hash}`;
const before = await Promise.all(members.map(balance));
console.log('LUSD balances before:', before.map(String));
const payment = await sale?.purchase(amount);
const ids = payment ? [payment.id] : [];

for (let index = ids.length; index < members.length; index++) {
  const debtor = members[index];
  const creditor = members[(index + 1) % members.length];
  const ref = keccak256(toHex(`solver-restart:${crypto.randomUUID()}`));
  const { id } = await issue({ debtor, creditor, amount, ref, dueSeconds: 300 });
  ids.push(id);
  console.log(`Issued IOU ${id}`);
}

function startSolver() {
  return spawn(process.execPath, ['--import', '@netted/shared/service-env', 'dist/index.js'], {
    cwd: solverDir,
    env: { ...process.env, SOLVER_NAME: 'solver-a', PORT: '14003' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

type Event = { type: string; data: { roundId: string; score?: string; txHash?: Hex; recovered?: boolean; applied?: boolean } };
async function waitFor(child: ReturnType<typeof startSolver>, predicate: (event: Event) => boolean, timeoutMs: number) {
  const lines = createInterface({ input: child.stdout! });
  const timer = setTimeout(() => lines.close(), timeoutMs);
  try {
    for await (const line of lines) {
      console.log(line);
      const event = JSON.parse(line) as Event;
      if (predicate(event)) return event.data;
    }
    throw new Error('Solver did not emit the expected event');
  } finally {
    clearTimeout(timer);
    lines.close();
  }
}

async function stop(child: ReturnType<typeof startSolver>) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

let solver = startSolver();
try {
  const proposal = await waitFor(solver, (event) => event.type === 'clearing.proposed', 70_000);
  assert.equal(proposal.score, '3000000');
  await stop(solver);
  assert.equal((await publicClient.readContract({ ...read, functionName: 'rounds', args: [BigInt(proposal.roundId)] }))[3], false, 'Round finalized before restart');
  solver = startSolver();
  const finalize = await waitFor(solver, (event) => event.type === 'solver.status' && event.data.roundId === proposal.roundId && event.data.recovered === true, 65_000);
  assert.equal(finalize.applied, true);
  const receipt = await publicClient.waitForTransactionReceipt({ hash: finalize.txHash! });
  const reductions = parseEventLogs({ abi: read.abi, logs: receipt.logs, eventName: 'IOUReduced' })
    .filter((log) => log.address.toLowerCase() === contract.toLowerCase());
  assert.deepEqual(reductions.map(({ args }) => args.id), ids);
  for (const id of ids) {
    const iou = await publicClient.readContract({ ...read, functionName: 'getIOU', args: [id] });
    assert.equal(iou.state, 3);
    assert.equal(iou.remaining, 0n);
  }
  const after = await Promise.all(members.map(balance));
  assert.deepEqual(after, before);
  const proof = {
    roundId: proposal.roundId, score: proposal.score, ious: ids.map(String),
    balancesBefore: before.map(String), balancesAfter: after.map(String),
    proposal: hashscan(proposal.txHash!), finalize: hashscan(finalize.txHash!), recoveredFromCalldata: true,
    ...(payment && { purchase: { buyer: payment.buyerEns, seller: payment.sellerEns, iou: String(payment.id), transaction: hashscan(payment.hash) } }),
  };
  writeFileSync(new URL(payment ? '../data/x402-purchase-result.json' : '../data/solver-restart-result.json', import.meta.url), JSON.stringify(proof, null, 2) + '\n');
  console.log(proof);
} finally {
  await stop(solver);
}
