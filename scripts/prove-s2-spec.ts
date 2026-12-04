// Testnet S2 (spec numbers): a sage->writer return-path IOU is indexed, then the live quote API
// recommends sage over analyst with the exact new-cash and liquidity-adjusted costs from 03 section 7.2,
// matching the sim run. Uses analyst 10 LUSD / sage 12 LUSD and writer's live cash (5, free 4).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { keccak256, toHex } from 'viem';
import { makeTestnet } from './testnet.js';

const { agents, publicClient, read, wallet, issue } = makeTestnet();
const [writer, analyst, sage] = ['member-a', 'member-b', 'member-c'].map((name) => agents[name]);
const port = 14004;
const base = `http://127.0.0.1:${port}`;
const cwd = new URL('../services/netted-agent/', import.meta.url);
const returnPath = 10_000_000n; // sage owes writer 10 (the deep-brief), the loop's return edge
const quote = {
  buyer: writer.evm, dueSeconds: 300,
  candidates: [{ seller: analyst.evm, price: '10000000' }, { seller: sage.evm, price: '12000000' }],
};

const start = () => spawn(process.execPath, ['--import', '@netted/shared/service-env', 'dist/index.js'], {
  cwd, env: { ...process.env, PORT: String(port) }, stdio: 'inherit',
});
async function stop(child: ReturnType<typeof start>) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, 'exit');
  child.kill();
  await done;
}
async function ready() {
  for (let i = 0; i < 40; i++) {
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2_000) }).catch(() => null);
    if (response?.ok) return;
    await sleep(500);
  }
  throw new Error('Netted agent did not become ready');
}
async function json(path: string, init?: RequestInit) {
  const response = await fetch(base + path, { ...init, signal: AbortSignal.timeout(15_000) });
  assert.ok(response.ok, `${path}: HTTP ${response.status}`);
  return response.json();
}

const service = start();
let issued: bigint | undefined;
try {
  await ready();
  const ref = keccak256(toHex(`s2-spec:${crypto.randomUUID()}`));
  const receipt = await issue({ debtor: sage, creditor: writer, amount: returnPath, ref, dueSeconds: 300 });
  issued = receipt.id;
  console.log(`Issued return-path IOU ${issued} (sage -> writer, 10 LUSD) tx ${receipt.hash}`);

  // Wait until the indexer sees the open IOU before asking for the quote (the S2 "indexed before order" check).
  const visible = (state: { ious: { id: string; state: number }[] }) =>
    state.ious.some(({ id, state }) => id === issued?.toString() && state === 1);
  let state = await json('/state');
  for (let attempt = 0; attempt < 20 && !visible(state); attempt++) {
    await sleep(1_000);
    state = await json('/state');
  }
  assert.ok(visible(state), 'return-path IOU was not indexed as Open');
  console.log('Return-path IOU indexed as Open.');

  const result = await json('/quotes/evaluate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(quote),
  });
  const bySeller = Object.fromEntries(result.candidates.map((candidate: { seller: string }) => [candidate.seller.toLowerCase(), candidate]));
  const sageQuote = bySeller[sage.evm.toLowerCase()];
  const analystQuote = bySeller[analyst.evm.toLowerCase()];
  console.log('recommended:', result.recommended, result.recommended === sage.evm.toLowerCase() ? '(sage)' : '(NOT sage)');
  console.log('sage    :', JSON.stringify(sageQuote));
  console.log('analyst :', JSON.stringify(analystQuote));

  assert.equal(result.recommended, sage.evm.toLowerCase(), 'quote should recommend sage');
  assert.equal(sageQuote.newCash, '2000000', 'sage newCash = 2 LUSD');
  assert.equal(sageQuote.effectiveCost, '12020000', 'sage effectiveCost = 12.02 LUSD');
  assert.equal(sageQuote.loopClosing, true, 'sage closes the loop');
  assert.equal(analystQuote.newCash, '10000000', 'analyst newCash = 10 LUSD');
  assert.equal(analystQuote.effectiveCost, '13040000', 'analyst effectiveCost = 13.04 LUSD');
  console.log('\nTestnet S2 matches sim/spec: sage 2 new cash / 12.02; analyst 10 / 13.04; sage recommended.');
} finally {
  try {
    if (issued !== undefined) {
      const hash = await wallet(writer.privateKey).writeContract({ ...read, functionName: 'cancelIOU', args: [issued], gas: 1_000_000n });
      assert.equal((await publicClient.waitForTransactionReceipt({ hash })).status, 'success');
      console.log('Canceled fixture IOU:', issued.toString(), hash);
    }
  } finally {
    await stop(service);
  }
}
