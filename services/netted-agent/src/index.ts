import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { loadConfig, withRpcRetry, type EventEnvelope } from '@netted/shared';
import { nettedAbi } from '@netted/shared/abis/Netted';
import { startService } from '@netted/shared/service';
import { streamSSE } from 'hono/streaming';
import { createPublicClient, erc20Abi, http, type Address } from 'viem';
import { hederaTestnet } from 'viem/chains';
import { createAudit } from './audit.js';
import { contractReader, createIndexer, mirrorLogs } from './indexer.js';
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
  emit: ({ type, id, txHash, timestamp, args }) => publish(type, { ...args, txHash, consensusTimestamp: timestamp }, Date.now(), id),
});
const audit = config.HCS_TOPIC_ID && config.NETTED_AGENT_KEY && config.NETTED_AGENT_ACCOUNT_ID
  ? createAudit(config.NETTED_AGENT_ACCOUNT_ID, config.NETTED_AGENT_KEY, config.HCS_TOPIC_ID)
  : undefined;

startService('netted-agent', 4004, (app) => {
  app.get('/health', (c) => c.json({
    ok: !!indexer.state, address: config.NETTED_AGENT_ADDRESS, policy: 'ai', paused: config.AGENT_PAUSED, lastPoll: indexer.lastPoll,
  }, indexer.state ? 200 : 503));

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
    return c.body(serialize({ ...indexer.state, price: { lusdPerLcol: price }, defaultFund, currentRound: { id: roundId, bestScore: round[1], endSec: end } }),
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
      balance, availableCredit, reserve: config.CASH_RESERVE_LUSD,
    });
    publish('quote.evaluated', { buyer, ...result });
    if (audit && result.recommended && result.recommended !== cheapest) {
      const chosen = result.candidates.find(({ seller }) => seller === result.recommended)!;
      const message = {
        v: 1, type: 'decision', id: randomUUID(), ts: Math.floor(Date.now() / 1000), kind: 'quote', policy: 'ai', subject: buyer,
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
