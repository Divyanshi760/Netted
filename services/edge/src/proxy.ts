/**
 * Edge reverse proxy (plain Node http, no deps) for the public host.
 *
 * DEFAULT-DENY allowlist of exact public routes — everything else (incl. /.env, /internal,
 * /agent/pause|policy|reset-limits|decisions|state|ledger|events, /agent/quotes/evaluate,
 * /data/v1/forecast*) is 404/403:
 *
 *   GET  /agent/health
 *   GET  /agent/.well-known/agent-card.json
 *   POST /a2a                         -> netted-agent /a2a      (rate-limited)
 *   GET  /data/health
 *   GET  /data/.well-known/agent-card.json
 *   POST /data/a2a                    -> data-agent /a2a        (rate-limited)
 *   GET  /data/v1/lcol/price
 *
 * The forecast routes are intentionally NOT exposed here: the forecast product needs the
 * orchestrator (not deployed on the edge host), so advertising it publicly would 503 after payment.
 *
 * Config comes from the environment (never a file): PROXY_PORT/PORT, PROXY_HOST, DATA_AGENT_URL,
 * NETTED_AGENT_URL. Protections: POST /a2a and /data/a2a are rate-limited (10/min per IP, 30/min
 * overall, shared); bodies capped (8 KB -> 413); upstream calls time out (5 s -> 504).
 */
import http from 'node:http';

const PORT = Number(process.env.PROXY_PORT ?? process.env.PORT ?? 8787);
const HOST = process.env.PROXY_HOST ?? '0.0.0.0';
const DATA = new URL(process.env.DATA_AGENT_URL ?? 'http://127.0.0.1:4002');
const AGENT = new URL(process.env.NETTED_AGENT_URL ?? 'http://127.0.0.1:4004');

const BODY_CAP = 8 * 1024;       // 8 KB request-body cap
const UPSTREAM_TIMEOUT = 5_000;  // short upstream timeout
const RL_WINDOW = 60_000;
const RL_PER_IP = 10;            // POST /a2a + /data/a2a per IP per minute
const RL_OVERALL = 30;           // ... and across all IPs per minute

function send(res: http.ServerResponse, status: number, body = '') {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'text/plain' });
  res.end(body);
}

type Rule = { m: string; re: RegExp; base: URL; path: (p: string) => string; a2a?: boolean };
const rules: Rule[] = [
  { m: 'GET', re: /^\/agent\/health$/, base: AGENT, path: () => '/health' },
  { m: 'GET', re: /^\/agent\/\.well-known\/agent-card\.json$/, base: AGENT, path: () => '/.well-known/agent-card.json' },
  { m: 'POST', re: /^\/a2a$/, base: AGENT, path: () => '/a2a', a2a: true },
  { m: 'GET', re: /^\/data\/health$/, base: DATA, path: () => '/health' },
  { m: 'GET', re: /^\/data\/\.well-known\/agent-card\.json$/, base: DATA, path: () => '/.well-known/agent-card.json' },
  { m: 'POST', re: /^\/data\/a2a$/, base: DATA, path: () => '/a2a', a2a: true },
  { m: 'GET', re: /^\/data\/v1\/lcol\/price$/, base: DATA, path: () => '/v1/lcol/price' },
];

// sliding-window rate limiter for the a2a POSTs
const ipHits = new Map<string, number[]>();
let overall: number[] = [];
function rateLimited(ip: string): boolean {
  const cutoff = Date.now() - RL_WINDOW;
  overall = overall.filter((t) => t > cutoff);
  const arr = (ipHits.get(ip) ?? []).filter((t) => t > cutoff);
  if (overall.length >= RL_OVERALL || arr.length >= RL_PER_IP) { ipHits.set(ip, arr); return true; }
  const now = Date.now();
  arr.push(now); overall.push(now); ipHits.set(ip, arr);
  return false;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://proxy.local');
  const path = url.pathname;
  if (path === '/internal' || path.startsWith('/internal/')) return send(res, 403, 'forbidden');
  const rule = rules.find((r) => r.m === req.method && r.re.test(path));
  if (!rule) return send(res, 404, 'not found');

  if (rule.a2a) {
    const ip = (req.headers['x-forwarded-for']?.toString().split(',')[0].trim()) || req.socket.remoteAddress || '?';
    if (rateLimited(ip)) return send(res, 429, 'rate limited');
  }

  const chunks: Buffer[] = [];
  let size = 0;
  let done = false;
  const finish = (fn: () => void) => { if (!done) { done = true; fn(); } };
  req.on('data', (c: Buffer) => {
    size += c.length;
    if (size > BODY_CAP) { finish(() => send(res, 413, 'payload too large')); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('error', () => finish(() => send(res, 400, 'bad request')));
  req.on('end', () => finish(() => {
    const target = new URL(rule.path(path) + url.search, rule.base);
    const headers = { ...req.headers, host: target.host };
    const body = Buffer.concat(chunks);
    if (body.length) headers['content-length'] = String(body.length); else delete headers['content-length'];
    const up = http.request(target, { method: req.method, headers, timeout: UPSTREAM_TIMEOUT }, (pres) => {
      res.writeHead(pres.statusCode ?? 502, pres.headers);
      pres.pipe(res);
    });
    up.on('timeout', () => { up.destroy(); send(res, 504, 'upstream timeout'); });
    up.on('error', () => send(res, 502, 'upstream unavailable'));
    if (body.length) up.write(body);
    up.end();
  }));
});

server.listen(PORT, HOST, () => {
  console.log(`edge-proxy on ${HOST}:${PORT}  (allowlist default-deny)`);
  console.log(`  /data -> ${DATA.origin} · /agent,/a2a -> ${AGENT.origin}`);
  console.log(`  a2a rate limit ${RL_PER_IP}/min per IP, ${RL_OVERALL}/min overall · body cap ${BODY_CAP}B · upstream timeout ${UPSTREAM_TIMEOUT}ms`);
});

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => { server.close(() => process.exit(0)); });
}
