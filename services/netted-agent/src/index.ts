import { EventEmitter } from 'node:events';
import { z } from 'zod';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { loadConfig, withRpcRetry, type EventEnvelope } from '@netted/shared';
import { nettedAbi } from '@netted/shared/abis/Netted';
import { createDataMessageAgent } from '@netted/shared/a2a';
import { startService } from '@netted/shared/service';
import { streamSSE } from 'hono/streaming';
import { createPublicClient, erc20Abi, http, type Address } from 'viem';
import { hederaTestnet } from 'viem/chains';
import { createAudit } from './audit.js';
import { contractReader, createIndexer, mirrorLogs } from './indexer.js';
import { createChainExecution } from './exec/chain.js';
import { createDataClient } from './data/dataAgentClient.js';
import { TICK_MS } from './config.js';
import { createPoolReader } from './features/market.js';
import { createSnapshotReader } from './state/snapshot.js';
import { watchEconomy } from './economy-events.js';
import { createTick, runTick } from './policy.js';
import { evaluateQuotes, quoteRequest } from './quotes.js';

const config = loadConfig();
if (!config.NETTED_CONTRACT || !config.LUSD_EVM) throw new Error('NETTED_CONTRACT and LUSD_EVM are required');
const contract = config.NETTED_CONTRACT as Address;
const asset = config.LUSD_EVM as Address;
const client = withRpcRetry(createPublicClient({ chain: hederaTestnet, transport: http(config.HEDERA_RPC_URL, { timeout: 5_000 }) }));
const read = { address: contract, abi: nettedAbi } as const;
const events = new EventEmitter();
events.setMaxListeners(0);
const serialize = (value: unknown) => JSON.stringify(value, (_, field) => typeof field === 'bigint' ? field.toString() : field);
function publish(type: string, data: object, ts = Date.now(), id = randomUUID() as string) {
  const envelope: EventEnvelope = { type, source: 'netted-agent', ts, data };
  events.emit('event', { event: type, data: serialize(envelope), id });
}
const indexer = createIndexer({
  readLogs: mirrorLogs(config.HEDERA_MIRROR_URL, contract),
  readProjection: contractReader(client, contract),
  emit: ({ type, id, txHash, timestamp, args }) => {
    publish(type, { ...args, txHash, consensusTimestamp: timestamp }, Date.now(), id);
    if (type === 'clearing.applied' || type === 'iou.settled' || type === 'status.changed') tick.requestCredit();
  },
});
const audit = config.HCS_TOPIC_ID && config.NETTED_AGENT_KEY && config.NETTED_AGENT_ACCOUNT_ID
  ? createAudit(config.NETTED_AGENT_ACCOUNT_ID, config.NETTED_AGENT_KEY, config.HCS_TOPIC_ID)
  : undefined;

const officer = config.NETTED_AGENT_KEY
  ? createChainExecution(client, contract, config.NETTED_AGENT_KEY, config.HEDERA_RPC_URL) : undefined;
const pool = config.LCOL_LUSD_PAIR && config.LCOL_EVM
  ? createPoolReader(client, config.LCOL_LUSD_PAIR as Address, config.LCOL_EVM as Address) : undefined;
const readSnapshot = createSnapshotReader(client, contract, asset, config.CASH_RESERVE_LUSD, pool);
const data = audit ? createDataClient(config, audit) : undefined;
const tick = createTick(config, { audit, data, execution: officer?.execution, publish });
const paid: { seller: string; amount: bigint; at: number }[] = [];
void watchEconomy(config, {
  paid(seller, amount) { paid.push({ seller, amount, at: Math.floor(Date.now() / 1000) }); },
  scenario(phase, event) {
    if (phase === 'started') {
      data?.reset();
      if (event.policy === 'ai' || event.policy === 'fixed') tick.setPolicy(event.policy);
    }
    void audit?.({ v: 1, type: 'scenario', id: event.id, phase, at: Math.floor(Date.now() / 1000), policy: tick.policy })
      .then(receipt => publish('hcs.logged', receipt)).catch(() => console.error('Scenario audit failed'));
  },
})();
function authorized(header?: string) {
  const expected = Buffer.from(config.INTERNAL_SECRET ?? '');
  const received = Buffer.from(header ?? '');
  return expected.length > 0 && expected.length === received.length && timingSafeEqual(expected, received);
}

startService('netted-agent', 4004, (app) => {
  if (config.FEATURE_A2A) {
    const base = config.PUBLIC_NETTED_AGENT_URL ?? config.NETTED_AGENT_URL;
    const agent = createDataMessageAgent({
      name: 'Netted agent', description: 'Liquidity-adjusted netted quotes.',
      endpoint: `${base.replace(/\/$/, '')}/a2a`,
      skills: [{ id: 'quotes', name: 'Quotes', description: 'Evaluate supplier quotes.', tags: ['quotes'] }],
      async execute(data) {
        const response = await app.request('/quotes/evaluate', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
        });
        if (!response.ok) throw new Error('Quote evaluation unavailable');
        return response.json();
      },
    });
    app.get('/.well-known/agent-card.json', () => agent.card());
    app.post('/a2a', c => agent.rpc(c.req.raw));
  }

  app.get('/health', (c) => c.json({
    ok: !!indexer.state, address: officer?.address ?? config.NETTED_AGENT_ADDRESS, policy: tick.policy, paused: tick.isPaused(), llm: tick.llmStats, lastTick: tick.lastTick, lastPoll: indexer.lastPoll,
  }, indexer.state ? 200 : 503));

  app.get('/decisions', c => {
    const limit = z.coerce.number().int().min(1).max(250).safeParse(c.req.query('limit') ?? 50);
    return limit.success ? c.json(tick.history.slice(0, limit.data)) : c.json({ error: 'invalid_limit' }, 400);
  });
  app.post('/policy', async c => {
    if (!authorized(c.req.header('x-internal-secret'))) return c.json({ error: 'forbidden' }, 403);
    const body = z.object({ policy: z.enum(['ai', 'fixed']) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_policy' }, 400);
    tick.setPolicy(body.data.policy);
    return c.json({ policy: tick.policy });
  });
  app.post('/pause', async c => {
    if (!authorized(c.req.header('x-internal-secret'))) return c.json({ error: 'forbidden' }, 403);
    const body = z.object({ paused: z.boolean() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_pause' }, 400);
    tick.setPaused(body.data.paused);
    return c.json({ paused: tick.isPaused() });
  });

  app.post('/reset-limits', async c => {
    if (!authorized(c.req.header('x-internal-secret'))) return c.json({ error: 'forbidden' }, 403);
    if (tick.isPaused() || !indexer.state || indexer.updating) return c.json({ error: 'officer_unavailable' }, 503);
    const snapshot = await readSnapshot(indexer.state);
    const done = await runTick(snapshot, tick, undefined, true);
    return done ? c.json({ processed: true }) : c.json({ error: 'tick_busy' }, 409);
  });

  app.get('/state', async (c) => {
    if (!indexer.state) return c.json({ error: 'indexer_starting' }, 503);
    const [roundId, price, defaultFund] = await Promise.all([
      client.readContract({ ...read, functionName: 'currentRoundId' }),
      client.readContract({ ...read, functionName: 'collateralPrice' }),
      client.readContract({ ...read, functionName: 'defaultFund' }),
    ]);
    const [round, [, end]] = await Promise.all([
      client.readContract({ ...read, functionName: 'rounds', args: [roundId] }),
      client.readContract({ ...read, functionName: 'roundWindow', args: [roundId] }),
    ]);
    return c.body(serialize({ ...indexer.state, defaultedVolume: Object.fromEntries(indexer.state.defaultedVolume), price: { lusdPerLcol: price }, defaultFund, currentRound: { id: roundId, bestScore: round[1], endSec: end } }),
      200, { 'Content-Type': 'application/json' });
  });

  // Cheap, cached projection for the agent economy: the indexer's already-fetched members and IOUs,
  // served without any extra chain reads so buyers don't re-page the contract on every planning step.
  app.get('/ledger', (c) => {
    if (!indexer.state) return c.json({ error: 'indexer_starting' }, 503);
    return c.body(serialize({ members: indexer.state.members, ious: indexer.state.ious, indexedThrough: indexer.state.indexedThrough }),
      200, { 'Content-Type': 'application/json' });
  });

  app.get('/events', (c) => streamSSE(c, async (stream) => {
    const send = (event: { event: string; data: string; id: string }) => { void stream.writeSSE(event).catch(() => stream.abort()); };
    events.on('event', send);
    stream.onAbort(() => { events.off('event', send); });
    try {
      while (!stream.aborted) {
        await stream.write(': heartbeat\n\n');
        await stream.sleep(15_000);
      }
    } finally {
      events.off('event', send);
    }
  }));

  app.post('/quotes/evaluate', async (c) => {
    const parsed = quoteRequest.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_quote', issues: parsed.error.issues }, 400);
    if (!indexer.state || indexer.updating || Date.now() - (indexer.lastPoll ?? 0) > 15_000) {
      return c.json({ error: 'indexer_unavailable' }, 503);
    }
    const { buyer } = parsed.data;
    const [block, round, params, balance, availableCredit] = await Promise.all([
      client.getBlock(),
      client.readContract({ ...read, functionName: 'currentRoundId' }),
      client.readContract({ ...read, functionName: 'params' }),
      client.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [buyer] }),
      client.readContract({ ...read, functionName: 'availableCredit', args: [buyer] }),
    ]);
    const [, end] = await client.readContract({ ...read, functionName: 'roundWindow', args: [round] });
    if (indexer.updating) return c.json({ error: 'indexer_updating' }, 503);
    const { cheapest, ...result } = evaluateQuotes(parsed.data, indexer.state, {
      nowSec: Number(block.timestamp), roundEndSec: Number(end), safetySec: Number(params[17]),
      balance, availableCredit, reserve: config.CASH_RESERVE_LUSD, policy: tick.policy,
    });
    publish('quote.evaluated', { buyer, ...result });
    if (audit && result.recommended && result.recommended !== cheapest) {
      const chosen = result.candidates.find(({ seller }) => seller === result.recommended)!;
      const message = {
        v: 1, type: 'decision', id: randomUUID(), ts: Math.floor(Date.now() / 1000), kind: 'quote', policy: tick.policy, subject: buyer,
        chosen: { seller: chosen.seller, newCash: chosen.newCash.toString(), effectiveCost: chosen.effectiveCost.toString() },
        alternatives: [cheapest], reason: 'The recommended quote has the lowest liquidity-adjusted cost.', llm: 'none',
      };
      void audit(message).then((receipt) => publish('hcs.logged', { ...receipt, decisionId: message.id })).catch((error: unknown) => {
        console.error('Quote audit submission failed', error instanceof Error ? error.message : 'Unknown error');
      });
    }
    return c.body(serialize(result), 200, { 'Content-Type': 'application/json' });
  });
});
void indexer.run();

async function decisionLoop() {
  try {
    if (indexer.state && !indexer.updating && Date.now() - (indexer.lastPoll ?? 0) < 15_000) {
      const snapshot = await readSnapshot(indexer.state);
      while (paid.length && paid[0].at < snapshot.nowSec - 300) paid.shift();
      const external = new Map(snapshot.stress.external);
      if (tick.policy === 'ai' && paid.length && data) {
        const fleet = await data.members().catch(() => []);
        for (const member of snapshot.members) {
          const entry = fleet.find(item => item.evm.toLowerCase() === member.address.toLowerCase());
          if (!entry) continue;
          const total = paid.filter(sale => sale.seller === entry.label).reduce((sum, sale) => sum + sale.amount, 0n);
          if (total > 0n) external.set(member.address, [1, 2, 3, 4, 5].map(i => ({
            atSec: snapshot.nowSec + i * 60, amount: total / 5n,
          })));
        }
      }
      await runTick({ ...snapshot, stress: { ...snapshot.stress, external } }, tick);
    }
  } catch (error) {
    console.error('Netted decision tick failed', error instanceof Error ? error.message : 'Unknown error');
  } finally {
    setTimeout(() => { void decisionLoop(); }, TICK_MS).unref();
  }
}
void decisionLoop();
