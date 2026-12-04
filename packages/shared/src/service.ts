import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import pino from 'pino';
import { loadConfig } from './config.js';

// Re-exported so services can build their own HTTP app without depending on hono directly.
export { streamSSE } from 'hono/streaming';
export { Hono } from 'hono';
export { serve } from '@hono/node-server';

export function startService(source: string, defaultPort: number, configure?: (app: Hono) => void, explicitPort?: number) {
  const { PORT } = loadConfig();
  const port = explicitPort ?? PORT ?? defaultPort;
  const logger = pino({ name: source });
  const app = new Hono();

  configure?.(app);
  app.get('/health', (context) => context.json({ ok: true, service: source }));
  app.get('/events', (context) => streamSSE(context, async (stream) => {
    while (!stream.aborted) {
      await stream.write(': heartbeat\n\n');
      await stream.sleep(15_000);
    }
  }));

  serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, (info) => {
    logger.info({ port: info.port }, 'Listening');
  });
}
