import { EventEmitter } from 'node:events';
import { loadConfig } from '@netted/shared';
import { startService } from '@netted/shared/service';
import { streamSSE } from 'hono/streaming';
import type { Address, Hex } from 'viem';
import { createScheduler, json } from './scheduler.js';

const config = loadConfig();
if (config.SOLVER_NAME !== 'solver-a') throw new Error('Only solver-a is implemented');
if (!config.NETTED_CONTRACT || !config.SOLVER_A_KEY) throw new Error('NETTED_CONTRACT and SOLVER_A_KEY are required');

const events = new EventEmitter();
events.setMaxListeners(0);
let sequence = 0;
const solver = createScheduler({
  rpc: config.HEDERA_RPC_URL,
  mirror: config.HEDERA_MIRROR_URL,
  contract: config.NETTED_CONTRACT as Address,
  key: `0x${config.SOLVER_A_KEY.replace(/^0x/i, '')}` as Hex,
  emit(type, data) {
    const event = { id: String(++sequence), event: type, data: json({ type, source: config.SOLVER_NAME, ts: Date.now(), data }) };
    console.log(event.data);
    events.emit('update', event);
  },
});

startService(config.SOLVER_NAME, 4003, (app) => {
  app.get('/health', (c) => c.json({ ok: true, solver: config.SOLVER_NAME, strategy: 'greedy-long', address: solver.address }));
  app.get('/state', (c) => c.body(json(solver.status), 200, { 'Content-Type': 'application/json' }));
  app.get('/events', (c) => streamSSE(c, async (stream) => {
    const send = (event: { id: string; event: string; data: string }) => { void stream.writeSSE(event).catch(() => stream.abort()); };
    events.on('update', send);
    stream.onAbort(() => { events.off('update', send); });
    try {
      while (!stream.aborted) {
        await stream.write(': heartbeat\n\n');
        await stream.sleep(15_000);
      }
    } finally {
      events.off('update', send);
    }
  }));
});
void solver.run();
