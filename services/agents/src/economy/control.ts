import { timingSafeEqual } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { Config, EventEnvelope } from '@netted/shared';
import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { createRuntime, type Start } from './runtime.js';

type Runtime = ReturnType<typeof createRuntime>;
type ScheduleItem = { at: number; service: string; buyer?: string; seller?: string };
const scenarios: Record<string, { duration: number; schedule: ScheduleItem[] }> = {
  S1: { duration: 420, schedule: [{ at: 0, service: 'report' }] },
  S3: { duration: 720, schedule: [0, 40, 80].map(at => ({ at, service: 'charts' })) },
  S4: { duration: 720, schedule: [0, 20, 40].map(at => ({ at, service: 'charts' })) },
  S2: { duration: 480, schedule: [{ at: 0, service: 'deep-brief', buyer: 'sage', seller: 'writer' }, { at: 60, service: 'report' }] },
};
const startInput = z.object({
  id: z.enum(['S1', 'S2', 'S3', 'S4', 'S5']),
  mode: z.enum(['netted', 'cash', 'cash-sell']),
  policy: z.enum(['ai', 'fixed']),
  seed: z.number().int().safe().default(1),
});
const experimentDir = new URL('../../../../data/experiments/', import.meta.url);
const encode = (data: unknown) => JSON.stringify(data, (_, value) => typeof value === 'bigint' ? value.toString() : value);
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

export function registerControls(
  app: Hono,
  config: Config,
  location: 'sim' | 'testnet',
  { autoTick = true, makeRuntime = createRuntime, internalApp }: { autoTick?: boolean; makeRuntime?: typeof createRuntime; internalApp?: Hono } = {},
) {
  let start: Start = { mode: 'netted', policy: 'ai', seed: 1 };
  const origin = new URL(config.AGENTS_URL).origin;
  const request: typeof fetch = (input, init) => {
    const outgoing = new Request(input, init);
    return new URL(outgoing.url).origin === origin
      ? Promise.resolve(app.fetch(outgoing))
      : fetch(outgoing);
  };
  let runtime = makeRuntime(config, location, start, request);
  let scenario: { id: string; startedAt: number; next: number; processing?: Promise<unknown> } | undefined;
  let changing = false;
  let stepping: Promise<void> | undefined;
  const listeners = new Set<(event: EventEnvelope) => void>();
  const forward = (event: EventEnvelope) => { for (const listener of listeners) listener(event); };
  runtime.economy.events.on('event', forward);
  function replace(value: Runtime) {
    runtime.economy.events.off('event', forward);
    runtime = value;
    runtime.economy.events.on('event', forward);
  }

  function paymentSchedule() {
    return { startedAt: scenario?.startedAt, seed: start.seed,
      revenueResumes: scenario?.id === 'S4' ? { render: scenario.startedAt + 480 } : undefined,
      marketPayments: runtime.economy.paymentSchedule(),
      expectedBacklog: scenario?.id === 'S4' ? { role: 'render', amount: '24000000', atSec: scenario.startedAt + 480 } : undefined };
  }

  async function step() {
    if (changing) return;
    if (stepping) return stepping;
    stepping = (async () => {
      if (scenario?.id === 'S4' && runtime.backend.now() >= scenario.startedAt + 480) {
        runtime.economy.setRevenue('render', true);
      }
      if (scenario?.id === 'S3' && runtime.backend.now() >= scenario.startedAt + 100 && location === 'sim') {
        runtime.setPrice(-75);
      }
      await runtime.step(scenario ? paymentSchedule() : undefined);
      if (!scenario) return;
      const run = scenario;
      const definition = scenarios[run.id];
      const elapsed = runtime.backend.now() - run.startedAt;
      const item = definition.schedule[run.next];
      if (item && elapsed >= item.at && !run.processing && !runtime.economy.busy) {
        run.next++;
        const order = item.buyer && item.seller
          ? runtime.economy.creditOrder(item.buyer, item.seller, item.service)
          : runtime.economy.marketOrder({ service: item.service });
        run.processing = order.catch((error: unknown) => {
          if (item.buyer) run.next = definition.schedule.length;
          runtime.economy.emit('scenario.order_failed', { id: run.id, service: item.service, reason: reason(error) });
        }).finally(() => { run.processing = undefined; });
      }
      if (location === 'sim') await run.processing;
      if (elapsed >= definition.duration && !run.processing && !runtime.economy.busy) {
        runtime.economy.enableDeepBrief(false);
        runtime.economy.emit('scenario.ended', { id: run.id, mode: start.mode, policy: start.policy });
        scenario = undefined;
      }
    })().finally(() => { stepping = undefined; });
    return stepping;
  }

  app.get('/health', (c) => c.json({ ok: true, backend: location, scenario: scenario?.id ?? null, mode: start.mode, policy: start.policy }));
  app.get('/state', async (c) => {
    const snapshot = runtime;
    const members = await snapshot.directory.members();
    const ious = await snapshot.backend.getIOUs();
    const agents = await Promise.all(members.map(async ({ label, role, evm }) => ({
      label, role, address: evm, cash: await snapshot.backend.lusdBalance(evm), ...await snapshot.backend.getMember(evm),
      openIOUs: ious.filter((iou) => iou.state === 'Open' && iou.debtor.toLowerCase() === evm.toLowerCase()),
    })));
    return c.body(encode({
      agents, ...snapshot.economy.state(), scenario: scenario?.id ?? null,
      elapsedSec: scenario ? snapshot.backend.now() - scenario.startedAt : 0,
      spot: await snapshot.backend.spot(), priceReference: snapshot.priceReference(),
    }), 200, { 'Content-Type': 'application/json' });
  });
  app.get('/fleet', async (c) => c.json(await runtime.directory.members()));
  internalApp?.get('/internal/schedule', (c) => {
    const expected = Buffer.from(config.INTERNAL_SECRET ?? '');
    const received = Buffer.from(c.req.header('x-internal-secret') ?? '');
    if (!expected.length || expected.length !== received.length || !timingSafeEqual(expected, received)) return c.json({ error: 'forbidden' }, 403);
    return c.json({
      scenario: scenario?.id ?? null, ...paymentSchedule(),
      upcoming: scenario ? scenarios[scenario.id].schedule.slice(scenario.next) : [],
    });
  });
  app.get('/events', (c) => streamSSE(c, async (stream) => {
    const send = (event: EventEnvelope) => { void stream.writeSSE({ event: event.type, data: encode(event) }).catch(() => stream.abort()); };
    listeners.add(send);
    stream.onAbort(() => { listeners.delete(send); });
    try {
      while (!stream.aborted) {
        await stream.write(': heartbeat\n\n');
        await stream.sleep(15_000);
      }
    } finally { listeners.delete(send); }
  }));
  app.get('/agents/:label/services/:service', (c) => runtime.economy.handleSeller(c.req.param('label'), c.req.param('service'), c.req.raw));

  app.post('/scenario/start', async (c) => {
    const input = startInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: 'invalid_scenario' }, 400);
    const { id, ...settings } = input.data;
    if (!scenarios[id]) return c.json({ error: 'scenario_unavailable' }, 409);
    if (id === 'S2' && settings.mode !== 'netted') return c.json({ error: 'S2 requires Netted mode' }, 400);
    if (scenario || changing || runtime.economy.busy || runtime.economy.pendingPayments) return c.json({ error: 'economy_busy' }, 409);
    changing = true;
    try {
      if (stepping) await stepping;
      if (location === 'testnet' && (await runtime.backend.getIOUs()).some((iou) => iou.state === 'Open' && iou.remaining > 0n)) {
        return c.json({ error: 'open_testnet_ious' }, 409);
      }
      if (location === 'testnet') {
        const low = await runtime.preflight();
        if (low.length) return c.json({ error: 'low_agent_hbar', floorHbar: config.MIN_AGENT_HBAR, accounts: low }, 409);
      }
      const next = makeRuntime(config, location, settings, request);
      await runtime.economy.stop();
      replace(next);
      runtime.economy.enableDeepBrief(id === 'S2');
      if (id === 'S3' || id === 'S4') {
        runtime.economy.setRevenue('render', false);
        if (next.setDemoCash) {
          next.setDemoCash('render', 2_000_000n);
          if (id === 'S4') {
            next.setDemoCash('quant', 1_000_000n);
            next.setDemoCash('scout', 8_000_000n);
          }
        }
      }
      start = settings;
      scenario = { id, startedAt: runtime.backend.now(), next: 0 };
      runtime.economy.emit('scenario.started', { id, ...start });
      return c.json({ id, ...start }, 202);
    } catch (error) {
      return c.json({ error: reason(error) }, 409);
    } finally { changing = false; }
  });

  app.post('/scenario/reset', async (c) => {
    if (changing) return c.json({ error: 'economy_busy' }, 409);
    if (location === 'testnet' && (runtime.economy.busy || runtime.economy.pendingPayments || scenario?.processing)) {
      return c.json({ error: 'drain_testnet_jobs_and_payments' }, 409);
    }
    changing = true;
    try {
      if (stepping) await stepping;
      if (location === 'testnet') await runtime.resetBalances();
      if (scenario) runtime.economy.emit('scenario.ended', { id: scenario.id, reset: true });
      await runtime.economy.stop();
      await scenario?.processing;
      scenario = undefined;
      replace(makeRuntime(config, location, start, request));
      return c.json({ ok: true });
    } catch (error) {
      return c.json({ error: reason(error) }, 409);
    } finally { changing = false; }
  });

  app.post('/order', async (c) => {
    const body = z.object({ service: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_order' }, 400);
    if (changing) return c.json({ error: 'economy_busy' }, 409);
    try { return c.json(await runtime.economy.marketOrder(body.data)); }
    catch (error) { return c.json({ error: reason(error) }, 503); }
  });
  app.post('/shock/revenue', async (c) => {
    const body = z.object({ agent: z.string().min(1), on: z.boolean() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_shock' }, 400);
    const { agent, on } = body.data;
    if (!(await runtime.directory.members()).some((member) => member.role === agent)) return c.json({ error: 'unknown_role' }, 404);
    runtime.economy.setRevenue(agent, on);
    return c.json({ agent, on });
  });
  app.post('/shock/price', async (c) => {
    const body = z.union([z.object({ pct: z.number().int().gt(-100).safe() }), z.object({ reset: z.literal(true) })]).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_shock' }, 400);
    try { runtime.setPrice('pct' in body.data ? body.data.pct : undefined); }
    catch (error) { return c.json({ error: reason(error) }, 409); }
    return c.json({ reference: runtime.priceReference().toString() });
  });
  app.get('/experiments', async (c) => {
    const files = await readdir(experimentDir).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    });
    return c.json(files.filter((file) => file.endsWith('.json')).sort().reverse());
  });
  app.get('/experiments/:file', async (c) => {
    const file = c.req.param('file');
    if (!/^[a-zA-Z0-9_.-]+\.json$/.test(file)) return c.json({ error: 'invalid_experiment_file' }, 400);
    const content = await readFile(new URL(file, experimentDir), 'utf8').catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    return content ? c.body(content, 200, { 'Content-Type': 'application/json' }) : c.json({ error: 'not_found' }, 404);
  });

  const timer = autoTick ? setInterval(() => { void step().catch((error: unknown) => console.error('Economy tick:', reason(error))); }, 1_000).unref() : undefined;
  return { step, stop: () => clearInterval(timer), get runtime() { return runtime; } };
}
