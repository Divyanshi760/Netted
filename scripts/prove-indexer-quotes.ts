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
const quote = {
  buyer: writer.evm, dueSeconds: 300,
  candidates: [{ seller: analyst.evm, price: '2500000' }, { seller: sage.evm, price: '3000000' }],
};

function start() {
  return spawn(process.execPath, ['--import', '@netted/shared/service-env', 'dist/index.js'], {
    cwd, env: { ...process.env, PORT: String(port) }, stdio: 'inherit',
  });
}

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

async function subscribe() {
  const controller = new AbortController();
  const response = await fetch(`${base}/events`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]) });
  assert.ok(response.ok && response.body);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  async function wait(type: string, predicate: (data: Record<string, string>) => boolean) {
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`Missing SSE event ${type}`);
      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const event = JSON.parse(line.slice(6));
        if (event.type === type && predicate(event.data)) {
          return { data: event.data as Record<string, string>, emittedAt: Number(event.ts) };
        }
      }
    }
  }
  return { wait, close: () => controller.abort() };
}

let service = start();
let issued: bigint | undefined;
try {
  await ready();
  const events = await subscribe();
  const ref = keccak256(toHex(`indexer-proof:${crypto.randomUUID()}`));
  try {
    const receipt = await issue({ debtor: sage, creditor: writer, amount: 2_500_000n, ref, dueSeconds: 300 });
    issued = receipt.id;
    const { data: event, emittedAt } = await events.wait('iou.issued', ({ id }) => id === issued?.toString());
    assert.equal(event.txHash, receipt.hash);
    console.log('Indexed IOU:', event.id, 'transaction:', event.txHash);
    console.log('Consensus to SSE (ms):', emittedAt - Math.floor(Number(event.consensusTimestamp) * 1_000));
  } finally {
    events.close();
  }
  let first = await json('/state');
  const visible = (state: typeof first) => state.ious.some(({ id, state: status }: { id: string; state: number }) =>
    id === issued?.toString() && status === 1);
  for (let attempt = 0; attempt < 10 && !visible(first); attempt++) {
    await sleep(500);
    first = await json('/state');
  }
  assert.ok(visible(first));
  await stop(service);
  service = start();
  await ready();
  const rebuilt = await json('/state');
  for (const field of ['members', 'ious', 'rounds', 'defaults']) assert.deepEqual(rebuilt[field], first[field]);
  const eventsAfterRestart = await subscribe();
  try {
    const result = await json('/quotes/evaluate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(quote),
    });
    assert.equal(result.recommended, sage.evm.toLowerCase());
    assert.equal(result.candidates[0].newCash, '500000');
    assert.equal(result.candidates[1].newCash, '2500000');
    console.log('Restarted quote API:', JSON.stringify(result));
    const { data: audit } = await eventsAfterRestart.wait('hcs.logged', ({ sequence }) => !!sequence);
    console.log('Quote audit:', audit.topic, audit.sequence, audit.transaction);
  } finally {
    eventsAfterRestart.close();
  }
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
