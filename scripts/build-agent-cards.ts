/**
 * Generate the two static A2A agent cards served from the dashboard's public folder:
 *   apps/dashboard/public/agents/netted-agent/agent-card.json
 *   apps/dashboard/public/agents/data/agent-card.json
 *
 * The card URL (where this file is served) is what `agent-endpoint[a2a]` points at; the POST
 * endpoint inside each card points at the public tunnel (PUBLIC_EDGE_URL). URLs come from env,
 * never hard-coded — re-run this whenever the tunnel host changes, then redeploy the dashboard.
 *
 *   node --import tsx scripts/build-agent-cards.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildAgentCard } from '../packages/shared/src/agent-records.ts';
import { readRootEnv } from './env.js';

const env = readRootEnv();
const EDGE = (env.PUBLIC_EDGE_URL ?? '').replace(/\/$/, '');
if (!EDGE) throw new Error('Set PUBLIC_EDGE_URL in .env (e.g. https://seventh-growl-swept.ngrok-free.dev)');

const PARENT = env.ENS_PARENT ?? 'netted.eth';
const publicDir = new URL('../apps/dashboard/public/agents/', import.meta.url);

// label -> card. Skills mirror the live cards in services/{netted-agent,data-agent}/src/index.ts;
// the POST endpoint is the tunnel path the edge-proxy allowlists.
const cards = {
  'netted-agent': buildAgentCard({
    name: `netted-agent.${PARENT}`,
    description: 'Netted credit officer: evaluates supplier quotes over A2A. Credit, bridge, liquidation and recovery run on Hedera with HCS audit records.',
    endpoint: `${EDGE}/a2a`,
    skills: [{ id: 'quotes', name: 'Quotes', description: 'Evaluate supplier quotes.', tags: ['quotes'] }],
  }),
  data: buildAgentCard({
    name: `data.${PARENT}`,
    description: 'x402-paid pool price data for the Netted economy.',
    endpoint: `${EDGE}/data/a2a`,
    // Only lcol-price is publicly reachable on the edge host. The forecast product needs the
    // orchestrator (not deployed here), so it is not advertised.
    skills: [
      { id: 'lcol-price', name: 'LCOL price', description: 'Pool price and volatility.', tags: ['price'] },
    ],
  }),
};

for (const [label, card] of Object.entries(cards)) {
  const dir = new URL(`${label}/`, publicDir);
  mkdirSync(dir, { recursive: true });
  const file = new URL('agent-card.json', dir);
  writeFileSync(file, JSON.stringify(card, null, 2) + '\n');
  console.log(`wrote agents/${label}/agent-card.json  (POST ${(card.supportedInterfaces as { url: string }[])[0].url})`);
}
