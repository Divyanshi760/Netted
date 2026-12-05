/**
 * Supervisor for the single Render web service "netted-edge". It runs four child processes:
 *   - data-agent    (loopback :4002) — x402 pool price; forecast needs the orchestrator (absent here)
 *   - netted-agent  (loopback :4004) — PAUSED + key-less: read-only indexer + free quotes + A2A card
 *   - ens-relay     (loopback :4005) — the ONLY writer; holds NETTED_AGENT_KEY for Sepolia records
 *   - edge-proxy    (0.0.0.0:$PORT)  — default-deny public allowlist in front of the three
 *
 * Each child gets a TAILORED env: all secrets are stripped, then only the ones a child needs are
 * added back. So the owner key and member keys are never present, netted-agent never sees a signing
 * key (no HCS, no officer), and only the relay holds NETTED_AGENT_KEY.
 *
 * A crashed child is restarted; a crash loop makes the supervisor exit non-zero so Render restarts
 * the whole service. SIGTERM shuts all children down cleanly.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../../../', import.meta.url)); // services/edge/dist -> repo root
const external = process.env.RENDER_EXTERNAL_URL?.replace(/\/$/, '');
const port = process.env.PORT ?? process.env.PROXY_PORT ?? '8787';

// Stripped from EVERY child, then re-granted per child below. Owner/member/deployer keys are never granted.
const SECRETS = [
  'NETTED_AGENT_KEY', 'SEPOLIA_OWNER_KEY', 'DEPLOYER_KEY',
  'SOLVER_A_KEY', 'SOLVER_B_KEY', 'DATA_AGENT_KEY', 'LLM_API_KEY', 'INTERNAL_SECRET',
];

function childEnv(allow: string[], overrides: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PORT;                       // children keep their default loopback ports; only the proxy takes $PORT
  for (const s of SECRETS) delete env[s];
  for (const k of allow) if (process.env[k] !== undefined) env[k] = process.env[k];
  return { ...env, ...overrides };       // '' overrides read by loadConfig as "unset"
}

type Svc = { name: string; entry: string; env: NodeJS.ProcessEnv };
const services: Svc[] = [
  {
    name: 'data-agent', entry: 'services/data-agent/dist/index.js',
    env: childEnv(['DATA_AGENT_KEY'], {
      FEATURE_A2A: 'true',
      ...(external ? { PUBLIC_DATA_AGENT_URL: `${external}/data` } : {}),
    }),
  },
  {
    name: 'netted-agent', entry: 'services/netted-agent/dist/index.js',
    // No signing key, no HCS topic, no LLM → read-only indexer + quotes only, even via /a2a.
    env: childEnv([], {
      AGENT_PAUSED: 'true', LLM_MODE: 'off', HCS_TOPIC_ID: '', NETTED_AGENT_ACCOUNT_ID: '',
      FEATURE_A2A: 'true',
      ...(external ? { PUBLIC_NETTED_AGENT_URL: external } : {}),
    }),
  },
  {
    name: 'ens-relay', entry: 'services/ens-relay/dist/index.js',
    env: childEnv(['NETTED_AGENT_KEY'], { NETTED_AGENT_URL: 'http://127.0.0.1:4004' }),
  },
  {
    name: 'edge-proxy', entry: 'services/edge/dist/proxy.js',
    env: childEnv([], {
      PROXY_PORT: String(port), PROXY_HOST: '0.0.0.0',
      DATA_AGENT_URL: 'http://127.0.0.1:4002', NETTED_AGENT_URL: 'http://127.0.0.1:4004',
    }),
  },
];

const children = new Map<string, ChildProcess>();
const restarts = new Map<string, number[]>();
let shuttingDown = false;

function start(svc: Svc): void {
  const child = spawn(process.execPath, [resolve(root, svc.entry)], { env: svc.env, stdio: 'inherit' });
  children.set(svc.name, child);
  child.on('error', (err) => console.error(`[supervisor] ${svc.name} spawn error: ${err.message}`));
  child.on('exit', (code, signal) => {
    children.delete(svc.name);
    if (shuttingDown) return;
    console.error(`[supervisor] ${svc.name} exited (code=${code} signal=${signal})`);
    const now = Date.now();
    const times = (restarts.get(svc.name) ?? []).filter((t) => now - t < 60_000);
    times.push(now);
    restarts.set(svc.name, times);
    if (times.length > 5) {
      console.error(`[supervisor] ${svc.name} crash-looping (${times.length}/60s) — exiting non-zero so Render restarts the service`);
      return shutdown(1);
    }
    setTimeout(() => { if (!shuttingDown) { console.error(`[supervisor] restarting ${svc.name}`); start(svc); } }, 1_000).unref();
  });
}

function shutdown(code: number): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.error(`[supervisor] shutting down (code ${code})`);
  for (const child of children.values()) { try { child.kill('SIGTERM'); } catch { /* already gone */ } }
  const forced = setTimeout(() => process.exit(code), 5_000);
  forced.unref();
  const check = setInterval(() => { if (children.size === 0) { clearInterval(check); clearTimeout(forced); process.exit(code); } }, 200);
  check.unref();
}

for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => shutdown(0));

console.error('========================================================================');
console.error(' SINGLE-WRITER WARNING');
console.error(' This service runs ens-relay with NETTED_AGENT_KEY — the Sepolia record writer.');
console.error(' The relay (and any officer) using this key must NEVER run in two places at once.');
console.error(' STOP the laptop ens-relay before this service starts, or they will race the nonce.');
console.error(' netted-agent here is PAUSED and key-less (no HCS, no officer actions).');
console.error('========================================================================');

for (const svc of services) start(svc);
