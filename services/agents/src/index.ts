import { Hono } from 'hono';
import { loadConfig } from '@netted/shared';
import { startService } from '@netted/shared/service';
import { registerControls } from './economy/control.js';

const config = loadConfig();
const internal = new Hono();
startService('agents', 4001, app => registerControls(app, config, config.AGENTS_BACKEND, { internalApp: internal }));
if (config.INTERNAL_SECRET) {
  const port = Number(new URL(config.AGENTS_INTERNAL_URL).port || 80);
  startService('agents-internal', port, app => app.route('/', internal), port);
}
