import { loadConfig } from '@netted/shared';
import { startService } from '@netted/shared/service';
import { registerControls } from './economy/control.js';

const config = loadConfig();
startService('agents', 4001, (app) => registerControls(app, config, config.AGENTS_BACKEND));
