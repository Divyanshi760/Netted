import { z } from 'zod';

const httpUrl = z.string().url().regex(/^https?:\/\//i, 'Expected an HTTP(S) URL');
const loopbackUrl = httpUrl.refine(value => {
  const url = new URL(value);
  return url.hostname === '127.0.0.1' && !url.username && !url.password && !url.search && !url.hash;
}, 'Expected a numeric loopback HTTP URL');
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'Expected an EVM address');
const entityId = z.string().regex(/^\d+\.\d+\.\d+$/, 'Expected a Hedera entity ID');
const flag = z.enum(['true', 'false']).transform((value) => value === 'true');
const positiveInteger = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive().safe());
const lusdBaseUnits = z.string().regex(/^\d+(\.\d{1,6})?$/).transform((value) => {
  const [whole, fractional = ''] = value.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(fractional.padEnd(6, '0'));
});

const schema = z.object({
  HEDERA_RPC_URL: httpUrl.default("https://testnet.hashio.io/api"),
  HEDERA_MIRROR_URL: httpUrl.default("https://testnet.mirrornode.hedera.com"),
  SEPOLIA_RPC_URL: httpUrl.optional(),
  NETTED_CONTRACT: address.optional(),
  LUSD_TOKEN_ID: entityId.optional(),
  LUSD_EVM: address.optional(),
  LCOL_TOKEN_ID: entityId.optional(),
  LCOL_EVM: address.optional(),
  SAUCERSWAP_ROUTER: address.optional(),
  SAUCERSWAP_FACTORY: address.optional(),
  LCOL_LUSD_PAIR: address.optional(),
  HCS_TOPIC_ID: entityId.optional(),
  ERC8004_IDENTITY_REGISTRY: address.optional(),
  ENS_PARENT: z.string().min(1).default("netted.eth"),
  ENS_PLAN: z.enum(['A', 'B']).default("A"),
  DEPLOYER_ACCOUNT_ID: entityId.optional(),
  DEPLOYER_KEY: z.string().min(1).optional(),
  NETTED_AGENT_KEY: z.string().min(1).optional(),
  SEPOLIA_OWNER_KEY: z.string().min(1).optional(),
  SOLVER_A_KEY: z.string().min(1).optional(),
  SOLVER_B_KEY: z.string().min(1).optional(),
  AGENT_KEYS_FILE: z.string().min(1).default("./data/agents.json"),
  // The data agent's own Hedera account (x402 fee payer). Env-first for production (Render); the
  // AGENT_KEYS_FILE fallback is local-dev only. Never the owner or any member key.
  DATA_AGENT_ACCOUNT_ID: entityId.optional(),
  DATA_AGENT_KEY: z.string().min(1).optional(),
  NETTED_AGENT_ADDRESS: address.optional(),
  NETTED_AGENT_ACCOUNT_ID: entityId.optional(),
  AGENTS_INTERNAL_URL: loopbackUrl.default("http://127.0.0.1:4006"),
  DATA_AGENT_DEV_URL: loopbackUrl.optional(),
  INTERNAL_SECRET: z.string().min(1).optional(),
  CASH_RESERVE_LUSD: lusdBaseUnits.default('1'),
  MIN_AGENT_HBAR: positiveInteger.default('10'),   // refuse to start a testnet scenario below this HBAR floor (gas headroom)
  PRICE_SAMPLE_MS: positiveInteger.default("5000"),
  FORECAST_NOISE_PCT: z.coerce.number().min(0).max(100).default(15),
  FORECAST_MISS_PROB: z.coerce.number().min(0).max(1).default(0.10),
  DATA_BUDGET_PER_HOUR: lusdBaseUnits.default("10"),
  ENS_NUMERIC_INTERVAL_SEC: positiveInteger.default("180"),
  MAX_FLEET_SIZE: positiveInteger.default("12"),
  AGENT_PAUSED: flag.default("false"),
  FEATURE_ERC8004: flag.default("false"),
  FEATURE_ENSIP28: flag.default("false"),
  FEATURE_A2A: flag.default("false"),
  LLM_PROVIDER: z.string().min(1).default("gemini"),
  LLM_MODE: z.enum(["always", "close", "off"]).default("always"),
  LLM_MODEL: z.string().min(1).optional(),
  LLM_API_KEY: z.string().min(1).optional(),
  AGENTS_URL: httpUrl.default("http://localhost:4001"),
  AGENTS_BACKEND: z.enum(['sim', 'testnet']).default('sim'),
  DATA_AGENT_URL: httpUrl.default("http://localhost:4002"),
  SOLVER_NAME: z.enum(['solver-a', 'solver-b']).default('solver-a'),
  PORT: positiveInteger.pipe(z.number().max(65_535)).optional(),
  SOLVER_A_URL: httpUrl.default("http://localhost:4003"),
  SOLVER_B_URL: httpUrl.default("http://localhost:4013"),
  NETTED_AGENT_URL: httpUrl.default("http://localhost:4004"),
  ENS_RELAY_URL: httpUrl.default("http://localhost:4005"),
  PUBLIC_AGENTS_URL: httpUrl.optional(),
  PUBLIC_DATA_AGENT_URL: httpUrl.optional(),
  PUBLIC_NETTED_AGENT_URL: httpUrl.optional(),
  DASHBOARD_URL: httpUrl.optional(),
});

export type Config = z.output<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const values = Object.fromEntries(
    Object.keys(schema.shape).map((key) => [key, env[key] === '' ? undefined : env[key]]),
  );
  return schema.parse(values);
}
