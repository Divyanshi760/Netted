/**
 * ENSIP-26 agent records: pure builders for the `agent-context` JSON blob and the A2A agent
 * card. Kept dependency-free and side-effect-free so they can be unit-tested and reused by
 * both the setup script (scripts/setup-ens.ts --urls) and the card generator
 * (scripts/build-agent-cards.ts). The shape follows docs/07-ens-relay.md section 6.6.
 *
 * Honesty rules baked in here (so the caller cannot accidentally over-claim):
 *  - `agent-context` must stay under 1 KB (ENS text record; spec 07 section 6.6).
 *  - a name that cannot trade (e.g. a regrown name not yet joined to the contract) must not
 *    advertise anything to sell or any way to be paid: callers pass no `sells`/`pay`, and the
 *    builder omits every empty field rather than emitting `[]`/`{}` placeholders.
 */

/** One sellable service as it appears in `agent-context.sells`. Price is in base units (string). */
export interface AgentSell {
  service: string;
  /** Price in the settlement token's base units, as a decimal string. Informational only. */
  price: string;
  /** Public URL a buyer calls for this service, when one exists. Omit for members with no public endpoint. */
  url?: string;
}

export interface AgentContextInput {
  /** Full ENS name, e.g. "render.netted.eth". */
  name: string;
  /** Short role label, e.g. "render". */
  role: string;
  /** A free-text sentence about what the agent does. */
  note?: string;
  /** ENS name this one replaces (regrow lineage), e.g. "editor.netted.eth". */
  replaces?: string;
  /** Services this agent sells. Omit or empty => the context advertises nothing to sell. */
  sells?: AgentSell[];
  /** How this agent can be paid. Omit => the context advertises no payment path. */
  pay?: { assets: string[]; schemes: string[] };
  /** A2A card URL, when the agent serves one. */
  a2a?: string;
  /** x402 base endpoint, when the agent exposes one publicly. */
  x402?: string;
  /** CAIP-ish reference to the Netted contract, e.g. "eip155:296:0x…". */
  netted?: string;
}

export const AGENT_CONTEXT_MAX_BYTES = 1024;

/** UTF-8 byte length without pulling in Node's Buffer (works in the browser bundle too). */
export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * Build the `agent-context` JSON string. Every optional field is omitted when absent or empty,
 * so a non-trading name (no `sells`/`pay`) produces a context that makes no trade/pay claim.
 * Throws if the result would exceed the 1 KB ENS text-record budget.
 */
export function buildAgentContext(input: AgentContextInput): string {
  const ctx: Record<string, unknown> = { name: input.name, role: input.role };
  if (input.note) ctx.note = input.note;
  if (input.replaces) ctx.replaces = input.replaces;
  if (input.sells && input.sells.length) ctx.sells = input.sells;
  if (input.pay && input.pay.assets.length && input.pay.schemes.length) ctx.pay = input.pay;
  if (input.a2a) ctx.a2a = input.a2a;
  if (input.x402) ctx.x402 = input.x402;
  if (input.netted) ctx.netted = input.netted;

  const json = JSON.stringify(ctx);
  const bytes = utf8Bytes(json);
  if (bytes > AGENT_CONTEXT_MAX_BYTES) {
    throw new Error(`agent-context for ${input.name} is ${bytes} bytes, over the ${AGENT_CONTEXT_MAX_BYTES} B limit`);
  }
  return json;
}

export interface AgentCardSkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
}

export interface AgentCardInput {
  /** Card `name` — we use the full ENS name so the card is self-identifying. */
  name: string;
  description: string;
  /** The JSON-RPC POST endpoint (A2A 1.0 `supportedInterfaces[].url`). */
  endpoint: string;
  skills: AgentCardSkill[];
}

/**
 * Build an A2A 1.0 agent card as a plain object (matches packages/shared/src/a2a.ts and the
 * worked example in docs/07-ens-relay.md section 6.6). The `endpoint` is the agent's public
 * JSON-RPC POST URL; the card itself is served from a static URL that `agent-endpoint[a2a]`
 * points at.
 */
export function buildAgentCard(input: AgentCardInput): Record<string, unknown> {
  return {
    name: input.name,
    description: input.description,
    version: '1.0.0',
    supportedInterfaces: [{ url: input.endpoint, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ['application/json', 'text/plain'],
    defaultOutputModes: ['application/json'],
    skills: input.skills,
  };
}
