/**
 * ENS relay: keeps each member's 5 dynamic records on Sepolia in sync with the Netted contract on
 * Hedera. Subscribes to the indexer's SSE as a trigger, reads the source of truth with `getMember`,
 * diffs/throttles through a single write queue (one nonce), and reconciles on startup and every
 * 5 minutes. This is the only process that may send Sepolia transactions with NETTED_AGENT_KEY
 * while running.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { EventEmitter } from 'node:events';
import { createPublicClient, createWalletClient, http, getAddress, type Address, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { normalize } from 'viem/ens';
import {
  loadConfig, ENS_SEPOLIA, REGISTRY_ABI, ENS_KEYS, COIN_TYPE, ENS_UPDATED, type EnsUpdated,
} from '@netted/shared';
import { Hono, serve, streamSSE } from '@netted/shared/service';
import { nettedAbi } from '@netted/shared/abis/Netted';
import pino from 'pino';
import { createWriteQueue } from './queue.js';
import { createWriter, formatBalanceEth } from './writer.js';
import { memberToRecords, parseRecords, ENS_KEY, type Member } from './sync.js';
import { onMemberEvent } from './events.js';

const log = pino({ name: 'ens-relay' });
// Keep the relay up through transient faults (e.g. a Sepolia RPC timeout in a fire-and-forget
// reconcile). Log loudly rather than letting an unhandled rejection terminate the process.
process.on('unhandledRejection', (reason) => log.error({ reason: String(reason) }, 'unhandledRejection (relay kept alive)'));
const config = loadConfig();
const nowSec = () => Math.floor(Date.now() / 1000);

function required<T>(value: T | undefined, name: string): T {
  if (value === undefined || value === null || value === '') throw new Error(`Missing ${name}`);
  return value;
}

const SEPOLIA_RPC = required(config.SEPOLIA_RPC_URL, 'SEPOLIA_RPC_URL');
const AGENT_KEY = required(config.NETTED_AGENT_KEY, 'NETTED_AGENT_KEY');
const NETTED_CONTRACT = required(config.NETTED_CONTRACT, 'NETTED_CONTRACT') as Address;
const PARENT = config.ENS_PARENT;
const PARENT_LABEL = PARENT.split('.')[0];
const UR = ENS_SEPOLIA.universalResolver as Address;
const RECONCILE_INTERVAL_MS = 5 * 60 * 1000;

const account = privateKeyToAccount(`0x${AGENT_KEY.replace(/^0x/i, '')}` as `0x${string}`);
const sep = createPublicClient({ chain: sepolia, cacheTime: 0, transport: http(SEPOLIA_RPC) });
const wallet = createWalletClient({ account, chain: sepolia, transport: http(SEPOLIA_RPC) });
const hedera: PublicClient = createPublicClient({ transport: http(config.HEDERA_RPC_URL) });

const queue = createWriteQueue({ numericIntervalSec: config.ENS_NUMERIC_INTERVAL_SEC, now: nowSec });
const emitter = new EventEmitter();
emitter.setMaxListeners(0);

const nameOf = (label: string) => `${label}.${PARENT}`;
let subregistry: Address;
const resolverCache = new Map<string, Address>();

async function resolverOf(name: string): Promise<Address> {
  const label = name.split('.')[0];
  const cached = resolverCache.get(label);
  if (cached) return cached;
  const resolver = await sep.readContract({ address: subregistry, abi: REGISTRY_ABI, functionName: 'getResolver', args: [label] }) as Address;
  if (!resolver || resolver === '0x0000000000000000000000000000000000000000') throw new Error(`No resolver for ${name}`);
  resolverCache.set(label, resolver);
  return resolver;
}

async function getMember(address: Address): Promise<Member> {
  const m = await hedera.readContract({ address: NETTED_CONTRACT, abi: nettedAbi, functionName: 'getMember', args: [address] }) as {
    status: number; joinedAt: bigint; deposit: bigint; creditLimit: bigint; outstanding: bigint; settledVolume: bigint;
  };
  return { status: Number(m.status), joinedAt: m.joinedAt, deposit: m.deposit, creditLimit: m.creditLimit, outstanding: m.outstanding, settledVolume: m.settledVolume };
}

// address → label, derived from ENS: read netted.fleet, then each name's Hedera EVM address record.
const labelByAddress = new Map<string, string>();
const fleetLabels: string[] = [];

async function buildFleetMap(): Promise<void> {
  const csv = (v: string | null | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const [fleet, prunedList] = await Promise.all([
    sep.getEnsText({ name: normalize(PARENT), key: ENS_KEYS.fleet, universalResolverAddress: UR }),
    sep.getEnsText({ name: normalize(PARENT), key: ENS_KEYS.pruned, universalResolverAddress: UR }),
  ]);
  const prunedLabels = new Set(csv(prunedList));
  // A pruned label is still reported Active on-chain; the relay must neither sync it nor revert its
  // netted.status. Exclude it from the active set and tell the queue to drop any stray offer for it.
  const labels = csv(fleet).filter((label) => !prunedLabels.has(label));
  queue.setPruned([...prunedLabels].map(nameOf));
  labelByAddress.clear();
  fleetLabels.length = 0;
  for (const label of labels) {
    const evm = await sep.getEnsAddress({ name: normalize(nameOf(label)), coinType: BigInt(COIN_TYPE.hederaEvm), universalResolverAddress: UR });
    if (!evm) { log.warn({ label }, 'fleet label has no Hedera address record; skipping'); continue; }
    labelByAddress.set(getAddress(evm).toLowerCase(), label);
    fleetLabels.push(label);
  }
  log.info({ members: fleetLabels.length, pruned: [...prunedLabels] }, 'fleet map built from ENS');
}

const labelOf = (address: Address): string | null => labelByAddress.get(address.toLowerCase()) ?? null;

// Seed the cache from ENS so a restart doesn't re-write unchanged records.
async function seedCache(): Promise<void> {
  for (const label of fleetLabels) {
    const name = nameOf(label);
    const keys = [ENS_KEY.status, ENS_KEY.creditLimit, ENS_KEY.outstanding, ENS_KEY.deposit, ENS_KEY.updatedAt];
    const entries = await Promise.all(keys.map(async (key) => [key, await sep.getEnsText({ name: normalize(name), key, universalResolverAddress: UR })] as const));
    queue.seed(name, parseRecords(Object.fromEntries(entries)));
  }
}

async function reconcile(): Promise<void> {
  // refresh: pick up regrown names and newly-pruned labels without a restart. A transient RPC
  // failure here must not crash the relay (the interval calls reconcile() fire-and-forget), so
  // swallow it and keep the previous fleet map until the next tick.
  try {
    await buildFleetMap();
  } catch (error) {
    log.warn({ error: String(error) }, 'reconcile fleet-map refresh failed; keeping previous map');
  }
  for (const label of fleetLabels) {
    const evm = [...labelByAddress].find(([, l]) => l === label)?.[0];
    if (!evm) continue;
    try {
      const member = await getMember(getAddress(evm));
      queue.offerReconcile(nameOf(label), memberToRecords(member, nowSec()));
    } catch (error) {
      log.warn({ label, error: String(error) }, 'reconcile read failed');
    }
  }
}

let guardCache: { at: number; mode: 'normal' | 'status-only' } | null = null;
async function currentGuard(): Promise<'normal' | 'status-only'> {
  if (guardCache && Date.now() - guardCache.at < 15_000) return guardCache.mode;
  const mode = await writer.guardMode();
  guardCache = { at: Date.now(), mode };
  return mode;
}

const writer = createWriter({ wallet, publicClient: sep, account, chain: sepolia, resolverOf });

// Optional supervised-run safety. Unset in normal operation. HALT_ON_WRITE_ERROR stops the loop on
// the first write error; MAX_WRITES halts after a confirmed-write count (catches a runaway reconcile).
const HALT_ON_WRITE_ERROR = process.env.RELAY_HALT_ON_WRITE_ERROR === 'true';
const MAX_WRITES = process.env.RELAY_MAX_WRITES ? Number(process.env.RELAY_MAX_WRITES) : Infinity;
// READ_ONLY makes the drain loop compute batches but send NOTHING on-chain (true dry run): it logs
// the intended records and confirms the batch so the queue advances. Use for rehearsals/tests where
// no Sepolia write is allowed. Unlike MAX_WRITES (which caps *after* a write), this prevents the write.
const READ_ONLY = process.env.RELAY_READ_ONLY === 'true';
let writeCount = 0;

let running = true;
async function drainLoop(): Promise<void> {
  while (running) {
    const guard = await currentGuard();
    const batch = queue.next(guard);
    if (!batch) { await sleep(1_000); continue; }
    if (READ_ONLY) {
      log.warn({ name: batch.name, records: batch.records }, 'READ_ONLY: skipping on-chain write (dry run)');
      queue.confirm(batch.name);
      continue;
    }
    try {
      const update = await writer.write(batch);
      queue.confirm(batch.name);
      guardCache = null; // balance moved
      writeCount += 1;
      emitter.emit(ENS_UPDATED, update);
      log.info({ name: update.name, records: update.records, txHash: update.txHash, block: update.blockNumber, writeCount }, 'ens.updated');
      if (writeCount >= MAX_WRITES) { running = false; log.warn({ writeCount, MAX_WRITES }, 'halting: reached MAX_WRITES'); }
    } catch (error) {
      queue.fail(batch.name); // no retry
      guardCache = null;
      log.error({ name: batch.name, error: String(error) }, 'write failed (dropped, not retried)');
      if (HALT_ON_WRITE_ERROR) { running = false; log.error('halting: RELAY_HALT_ON_WRITE_ERROR'); }
    }
  }
}

async function consumeEvents(signal: AbortSignal): Promise<void> {
  const url = `${config.NETTED_AGENT_URL.replace(/\/$/, '')}/events`;
  while (!signal.aborted) {
    try {
      const response = await fetch(url, { headers: { accept: 'text/event-stream' }, signal });
      if (!response.ok || !response.body) throw new Error(`indexer events HTTP ${response.status}`);
      log.info({ url }, 'subscribed to indexer events');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const data: string[] = [];
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          let line = buffer.slice(0, nl); buffer = buffer.slice(nl + 1);
          if (line.endsWith('\r')) line = line.slice(0, -1);
          if (line === '') {
            if (data.length) { await dispatch(data.join('\n')); data.length = 0; }
          } else if (line.startsWith('data:')) {
            data.push(line.slice(5).replace(/^ /, ''));
          } // ignore event:/id:/comment lines; the envelope carries the type
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      log.warn({ error: String(error) }, 'indexer stream dropped; reconnecting in 2s');
      await sleep(2_000);
    }
  }
}

async function dispatch(raw: string): Promise<void> {
  let envelope: { type?: string; data?: Record<string, unknown> };
  try { envelope = JSON.parse(raw); } catch { return; }
  if (!envelope.type || !envelope.data) return;
  try {
    await onMemberEvent(envelope.type, envelope.data, { labelOf, nameOf, getMember, queue, log: (m) => log.debug(m) });
  } catch (error) {
    log.warn({ type: envelope.type, error: String(error) }, 'event handling failed');
  }
}

function buildApp() {
  const app = new Hono();
  app.get('/health', (c) => c.json({ ok: true, service: 'ens-relay' }));
  app.get('/state', async (c) => c.json({
    guard: (await currentGuard()),
    balanceEth: formatBalanceEth(await writer.balanceWei()),
    members: fleetLabels,
    records: queue.state(),
  }));
  app.get('/events', (c) => streamSSE(c, async (stream) => {
    const send = (update: EnsUpdated) => { void stream.writeSSE({ event: ENS_UPDATED, data: JSON.stringify(update) }).catch(() => stream.abort()); };
    emitter.on(ENS_UPDATED, send);
    stream.onAbort(() => { emitter.off(ENS_UPDATED, send); });
    while (!stream.aborted) { await stream.write(': heartbeat\n\n'); await stream.sleep(15_000); }
  }));
  return app;
}

async function main(): Promise<void> {
  const port = config.PORT ?? 4005;
  const balance = await sep.getBalance({ address: account.address });
  const guard = balance < 20_000_000_000_000_000n ? 'status-only' : 'normal';
  log.info({ agent: account.address, balanceEth: formatBalanceEth(balance), guard }, 'relay signer');
  if (config.NETTED_AGENT_ADDRESS && getAddress(config.NETTED_AGENT_ADDRESS) !== account.address) {
    log.warn({ configured: config.NETTED_AGENT_ADDRESS, derived: account.address }, 'NETTED_AGENT_ADDRESS does not match NETTED_AGENT_KEY');
  }

  subregistry = await sep.readContract({ address: ENS_SEPOLIA.ethRegistry as Address, abi: REGISTRY_ABI, functionName: 'getSubregistry', args: [PARENT_LABEL] }) as Address;
  await buildFleetMap();
  await seedCache();

  const server = serve({ fetch: buildApp().fetch, hostname: '127.0.0.1', port }, (info) => log.info({ port: info.port }, 'Listening'));

  const controller = new AbortController();
  void consumeEvents(controller.signal);
  void drainLoop();
  await reconcile(); // startup reconcile
  setInterval(() => { void reconcile(); }, RECONCILE_INTERVAL_MS);

  // Actually release the port and exit on a signal (the server handle would otherwise keep the
  // event loop alive, so SIGTERM looked ignored and the port stayed held).
  const shutdown = () => {
    running = false;
    controller.abort();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2_000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main().catch((error) => { log.error({ error: String(error) }, 'relay failed to start'); process.exit(1); });
