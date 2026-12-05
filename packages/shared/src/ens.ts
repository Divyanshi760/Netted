/**
 * ENS (ENSv2 on Sepolia) single source of truth: deployment addresses, contract ABIs,
 * role bits, record keys, coin types, and id/salt helpers.
 *
 * Spec 07 (ENS relay) section 5: never hard-code these addresses or constants anywhere else —
 * the relay, setup-ens.ts and the dashboard all import them from here.
 *
 * Addresses and role bits were verified on-chain by the day-zero spike (scripts/ens-spike.ts,
 * 2026-12-04): plan A (per-key delegation) and the regrow handover both work. The computed
 * SUBNAME_ROLE_BITMAP matches the exact bitmap the .eth registrar granted netted.eth's owner.
 */
import {
  type Abi, type Address, type Hex, type PublicClient,
  keccak256, stringToHex, encodeAbiParameters, decodeAbiParameters, encodeFunctionData, toHex,
} from 'viem';
import { namehash, normalize } from 'viem/ens';

export const ENS_CHAIN_ID = 11155111; // Sepolia

/** ENSv2 Sepolia deployments (docs.ens.domains/learn/deployments; code-verified on-chain). */
export const ENS_SEPOLIA = {
  verifiableFactory: '0xda70306c98e97ece36f997a21368e53298572991',
  userRegistryImpl: '0x9bd8a88719068d09ecee662f36c0e3856708366a',
  permissionedResolverImpl: '0x115eb53f0c60696633855f90b138178fb40b2b2c',
  ethRegistry: '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4',
  universalResolver: '0x24e1d8e068620b647ca097f961a61055f4f42d72',
  ethRegistrar: '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3',
  mockUsdc: '0x240b0316df57887dbbe58b586508b19e633a14aa',
  mockDai: '0xf6fac8a58a0be13b9197f27c41b73162fe32572b',
} as const satisfies Record<string, Address>;

// ---------------------------------------------------------------------------
// Role bits. Each role is a bit position; its admin role is `role << 128`.
// Registry bit 0 (REGISTRAR) and resolver bit 0 (SET_ADDRESS) mean different
// things, so the two contracts have separate role tables — do not mix them.
// ---------------------------------------------------------------------------
export const ROOT_RESOURCE = 0n;
export const adminOf = (role: bigint): bigint => role << 128n;

/** PermissionedRegistry / UserRegistry / ETHRegistry roles. */
export const REGISTRY_ROLE = {
  REGISTRAR: 1n << 0n,
  RENEW: 1n << 16n,
  SET_SUBREGISTRY: 1n << 20n,
  SET_RESOLVER: 1n << 24n,
  CAN_TRANSFER: 1n << 28n,
} as const;

/**
 * PermissionedResolver roles. SET_DATA (bit 24) gates setData for ENSIP-24/28 data records —
 * distinct from SET_TEXT; confirmed on-chain by the EAC revert (missing roles = 1<<24) when the
 * owner, holding only SET_TEXT/SET_ADDRESS, tried setData. (Do not confuse with the registry's
 * SET_RESOLVER, also bit 24 but in a separate role table.)
 */
export const RESOLVER_ROLE = {
  SET_ADDRESS: 1n << 0n,
  SET_TEXT: 1n << 4n,
  SET_DATA: 1n << 24n,
} as const;

/**
 * The role set the .eth registrar grants a subname owner (spec 07 section 4). Verified to equal
 * the exact bitmap netted.eth's owner received at registration. Admin roles on a name can only be
 * granted at registration, so this must be passed to `register`.
 */
export const SUBNAME_ROLE_BITMAP =
  REGISTRY_ROLE.SET_RESOLVER | adminOf(REGISTRY_ROLE.SET_RESOLVER) |
  REGISTRY_ROLE.SET_SUBREGISTRY | adminOf(REGISTRY_ROLE.SET_SUBREGISTRY) |
  adminOf(REGISTRY_ROLE.CAN_TRANSFER);

/** Owner's grant on a parent subregistry at deploy: REGISTRAR + RENEW + their admins (spec 07 section 4). */
export const SUBREGISTRY_OWNER_BITMAP =
  REGISTRY_ROLE.REGISTRAR | adminOf(REGISTRY_ROLE.REGISTRAR) |
  REGISTRY_ROLE.RENEW | adminOf(REGISTRY_ROLE.RENEW);

/**
 * Resolver admin grant: text + address setters and their admins. The resolver validates role
 * bitmaps and reverts `EACInvalidRoleBitmap(uint256)` (selector 0x2a7b2d20) on a blanket mask, so
 * only ever grant specific defined role bits. Holding the SET_TEXT admin is what lets the owner
 * `grantSetterRoles` the per-key text roles to the Netted agent.
 */
export const RESOLVER_ADMIN_BITMAP =
  RESOLVER_ROLE.SET_ADDRESS | adminOf(RESOLVER_ROLE.SET_ADDRESS) |
  RESOLVER_ROLE.SET_TEXT | adminOf(RESOLVER_ROLE.SET_TEXT) |
  RESOLVER_ROLE.SET_DATA | adminOf(RESOLVER_ROLE.SET_DATA);

// ---------------------------------------------------------------------------
// ABIs (exact signatures from the deployed contracts, via Sourcify v2).
// ETHRegistry shares the PermissionedRegistry ABI.
// ---------------------------------------------------------------------------
export const VERIFIABLE_FACTORY_ABI = [
  { type: 'function', name: 'deployProxy', stateMutability: 'nonpayable', inputs: [{ name: 'implementation', type: 'address' }, { name: 'salt', type: 'uint256' }, { name: 'data', type: 'bytes' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'predictProxyAddress', stateMutability: 'view', inputs: [{ name: 'deployer', type: 'address' }, { name: 'salt', type: 'uint256' }], outputs: [{ type: 'address' }] },
  { type: 'event', name: 'ProxyDeployed', inputs: [{ name: 'sender', type: 'address', indexed: true }, { name: 'proxyAddress', type: 'address', indexed: true }, { name: 'salt', type: 'uint256', indexed: false }, { name: 'implementation', type: 'address', indexed: false }] },
] as const satisfies Abi;

export const REGISTRY_ABI = [
  { type: 'function', name: 'initialize', stateMutability: 'nonpayable', inputs: [{ name: 'grants', type: 'tuple[]', components: [{ name: 'account', type: 'address' }, { name: 'roleBitmap', type: 'uint256' }] }], outputs: [] },
  { type: 'function', name: 'register', stateMutability: 'nonpayable', inputs: [{ name: 'label', type: 'string' }, { name: 'owner', type: 'address' }, { name: 'registry', type: 'address' }, { name: 'resolver', type: 'address' }, { name: 'roleBitmap', type: 'uint256' }, { name: 'expiry', type: 'uint64' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'setResolver', stateMutability: 'nonpayable', inputs: [{ name: 'anyId', type: 'uint256' }, { name: 'resolver', type: 'address' }], outputs: [] },
  { type: 'function', name: 'setSubregistry', stateMutability: 'nonpayable', inputs: [{ name: 'anyId', type: 'uint256' }, { name: 'registry', type: 'address' }], outputs: [] },
  { type: 'function', name: 'getResolver', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'getSubregistry', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'getTokenId', stateMutability: 'view', inputs: [{ name: 'anyId', type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'getResource', stateMutability: 'view', inputs: [{ name: 'anyId', type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'ownerOf', stateMutability: 'view', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'grantRootRoles', stateMutability: 'nonpayable', inputs: [{ name: 'roleBitmap', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'revokeRootRoles', stateMutability: 'nonpayable', inputs: [{ name: 'roleBitmap', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'hasRootRoles', stateMutability: 'view', inputs: [{ name: 'roleBitmap', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'grantRoles', stateMutability: 'nonpayable', inputs: [{ name: 'resource', type: 'uint256' }, { name: 'roleBitmap', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'hasRoles', stateMutability: 'view', inputs: [{ name: 'resource', type: 'uint256' }, { name: 'roleBitmap', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'roles', stateMutability: 'view', inputs: [{ name: 'resource', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'uint256' }] },
] as const satisfies Abi;

export const RESOLVER_ABI = [
  { type: 'function', name: 'initialize', stateMutability: 'nonpayable', inputs: [{ name: 'grants', type: 'tuple[]', components: [{ name: 'account', type: 'address' }, { name: 'roleBitmap', type: 'uint256' }] }, { name: 'calls', type: 'bytes[]' }], outputs: [] },
  { type: 'function', name: 'grantSetterRoles', stateMutability: 'nonpayable', inputs: [{ name: 'setter', type: 'bytes' }, { name: 'account', type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'setText', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'bytes' }, { name: 'key', type: 'string' }, { name: 'value', type: 'string' }], outputs: [] },
  { type: 'function', name: 'setAddress', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'bytes' }, { name: 'coinType', type: 'uint256' }, { name: 'addressBytes', type: 'bytes' }], outputs: [] },
  { type: 'function', name: 'setData', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'bytes' }, { name: 'key', type: 'string' }, { name: 'value', type: 'bytes' }], outputs: [] },
  { type: 'function', name: 'data', stateMutability: 'view', inputs: [{ name: 'node', type: 'bytes32' }, { name: 'key', type: 'string' }], outputs: [{ type: 'bytes' }] },
  { type: 'function', name: 'grantRootRoles', stateMutability: 'nonpayable', inputs: [{ name: 'roleBitmap', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'revokeRootRoles', stateMutability: 'nonpayable', inputs: [{ name: 'roleBitmap', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'hasRootRoles', stateMutability: 'view', inputs: [{ name: 'roleBitmap', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'grantRoles', stateMutability: 'nonpayable', inputs: [{ name: 'resource', type: 'uint256' }, { name: 'roleBitmap', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'hasRoles', stateMutability: 'view', inputs: [{ name: 'resource', type: 'uint256' }, { name: 'roleBitmap', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'roles', stateMutability: 'view', inputs: [{ name: 'resource', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'multicall', stateMutability: 'nonpayable', inputs: [{ name: 'calls', type: 'bytes[]' }], outputs: [{ type: 'bytes[]' }] },
  { type: 'function', name: 'ROOT_RESOURCE', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
] as const satisfies Abi;

// ---------------------------------------------------------------------------
// Record keys (spec 07 section 6 / netted.md 7.7). Single source of truth.
// ---------------------------------------------------------------------------
export const ENS_KEYS = {
  // parent-only
  fleet: 'netted.fleet',
  pruned: 'netted.pruned',
  services: 'netted.services',
  // per agent
  member: 'netted.member',
  role: 'netted.role',
  replaces: 'netted.replaces',
  hederaAccount: 'netted.hederaAccount',
  capabilities: 'netted.capabilities',
  x402Endpoint: 'netted.x402Endpoint',
  settlementToken: 'netted.settlementToken',
  paymentSchemes: 'netted.paymentSchemes',
  contract: 'netted.contract',
  agentId: 'netted.agentId',
  // dynamic (written by the Netted agent)
  status: 'netted.status',
  creditLimit: 'netted.creditLimit',
  outstanding: 'netted.outstanding',
  deposit: 'netted.deposit',
  updatedAt: 'netted.updatedAt',
  // ENSIP-26 agent records (Tier 2). The two endpoints are plain URLs; agentContext is a
  // JSON blob kept under 1 KB (see agent-records.ts). The standard `url` text key is written
  // directly by setup-ens.ts --urls. agent-registration[...] (ENSIP-25) is built by
  // agentRegistrationKey() below, not listed here because it is keyed per registry/agentId.
  agentEndpointWeb: 'agent-endpoint[web]',
  agentEndpointA2a: 'agent-endpoint[a2a]',
  agentContext: 'agent-context',
} as const;

/** The exactly 5 keys the Netted agent may write on a member's resolver (spec 07 section 6.3). */
export const AGENT_DYNAMIC_KEYS = [
  ENS_KEYS.status, ENS_KEYS.creditLimit, ENS_KEYS.outstanding, ENS_KEYS.deposit, ENS_KEYS.updatedAt,
] as const;

/** Coin types for address records. Hedera EVM is ENSIP-11 `0x80000000 | 296`. */
export const COIN_TYPE = { eth: 60, hederaEvm: 2147483944 } as const;

// ---------------------------------------------------------------------------
// id + salt helpers
// ---------------------------------------------------------------------------

/** keccak256 of a single label (not a full name). */
export const labelhash = (label: string): Hex => keccak256(stringToHex(label));

/**
 * ENSv2 stores each name under a "canonical id": the labelhash with its low 32 bits (the EAC
 * version) zeroed. At registration the version is 0, so the canonical id equals the tokenId then.
 * Pass a label, a labelhash hex, or a bigint id. For the live tokenId (version may change), use
 * {@link getTokenId}.
 */
export const EAC_VERSION_MASK = (1n << 32n) - 1n;
export function canonicalId(labelOrHash: string | bigint): bigint {
  const h =
    typeof labelOrHash === 'bigint' ? labelOrHash
      : labelOrHash.startsWith('0x') ? BigInt(labelOrHash)
        : BigInt(labelhash(labelOrHash));
  return h & ~EAC_VERSION_MASK;
}

/**
 * Live tokenId (including the current EAC version) from the registry. `anyId` may be a labelhash,
 * a canonical id, or a tokenId — the registry resolves them interchangeably. Use this before
 * `ownerOf`/`setResolver`/`setSubregistry` when the version might not be 0.
 */
export async function getTokenId(
  client: PublicClient,
  registry: Address,
  anyId: bigint | Hex,
): Promise<bigint> {
  return client.readContract({
    address: registry,
    abi: REGISTRY_ABI,
    functionName: 'getTokenId',
    args: [typeof anyId === 'bigint' ? anyId : BigInt(anyId)],
  });
}

// Salt tags for per-name proxy deployment through the VerifiableFactory. One resolver per name
// (spec 07 section 4): the factory mixes msg.sender into the salt, so a single deployer needs a
// distinct inner salt per name. Never use ENS's example "OwnedResolver" salt (same for every name).
export const RESOLVER_SALT_TAG = 'netted.resolver';
export const SUBREGISTRY_SALT_TAG = 'netted.subregistry';

/** Per-name inner salt for `deployProxy`: keccak256(abi.encode(tag, namehash(name), 0)). */
export function perNameSalt(tag: string, name: string): bigint {
  return BigInt(keccak256(encodeAbiParameters(
    [{ type: 'string' }, { type: 'bytes32' }, { type: 'uint256' }],
    [tag, namehash(normalize(name)), 0n],
  )));
}

/** DNS wire encoding used by the resolver's `name` argument. dnsEncode("a.eth") = 0x01610365746800. */
export function dnsEncode(name: string): Hex {
  const bytes: number[] = [];
  for (const label of normalize(name).split('.')) {
    const l = new TextEncoder().encode(label);
    bytes.push(l.length, ...l);
  }
  bytes.push(0);
  return toHex(new Uint8Array(bytes));
}

// ---------------------------------------------------------------------------
// ENSIP-25: AI-agent registry verification (docs.ens.domains/ensip/25).
// A name proves it owns an ERC-8004 registry entry by setting the text record
//   agent-registration[<registry>][<agentId>] = "1"
// where <registry> is the ERC-7930 interoperable address of the registry.
// ---------------------------------------------------------------------------

/**
 * ERC-8004 IdentityRegistry — the 0x8004… CREATE2 singleton on Sepolia (the ENSIP-25 target
 * chosen 2026-12-05). Overridable via the ERC8004_IDENTITY_REGISTRY env; kept here so the
 * encoder and the register script share one source of truth.
 */
export const ERC8004_IDENTITY_REGISTRY_SEPOLIA =
  '0x8004A818BFB912233c491871b3d84c89A494BD9e' as Address;

/**
 * ERC-7930 interoperable address for an EVM contract. Byte layout:
 *   version(2) | chainType(2) | chainRefLen(1) | chainRef(n) | addrLen(1) | address(m)
 * version = 0x0001, chainType = 0x0000 (eip155). chainRef is the chain id as a big-endian
 * byte string with leading zero bytes stripped (minimal). Pinned to the ENSIP-25 mainnet
 * vector in the tests: erc7930(1, 0x8004A169…a432) ===
 *   0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432
 */
export function erc7930(chainId: bigint | number, address: Address): Hex {
  const addr = address.toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(addr)) throw new Error('erc7930: expected a 20-byte EVM address');
  let ref = BigInt(chainId).toString(16);
  if (ref === '0') ref = '';          // chain id 0 encodes as a zero-length reference
  else if (ref.length % 2) ref = `0${ref}`;
  const refLen = (ref.length / 2).toString(16).padStart(2, '0');
  return `0x00010000${refLen}${ref}14${addr}` as Hex;
}

/**
 * ENSIP-25 verification text-record key `agent-registration[<registry>][<agentId>]`. The
 * agentId is a registry-defined id (from ERC-8004 register()) and MUST NOT contain `[`/`]`.
 * The resolved value MUST be non-empty for the name to be considered verified; we set "1".
 */
export function agentRegistrationKey(registry7930: Hex, agentId: bigint | number | string): string {
  const id = String(agentId);
  if (id.includes('[') || id.includes(']')) throw new Error('agentRegistrationKey: agentId may not contain [ or ]');
  return `agent-registration[${registry7930.toLowerCase()}][${id}]`;
}

// ---------------------------------------------------------------------------
// ENSIP-24 data-record reads (used by ENSIP-28). A Permissioned Resolver has no standalone
// getters and answers only through the Universal Resolver's resolve(name, data).
// ---------------------------------------------------------------------------

/** ENSv2 Universal Resolver — only the resolve(name, data) entrypoint we need. */
export const UNIVERSAL_RESOLVER_ABI = [
  {
    type: 'function', name: 'resolve', stateMutability: 'view',
    inputs: [{ name: 'name', type: 'bytes' }, { name: 'data', type: 'bytes' }],
    outputs: [{ type: 'bytes' }, { name: 'resolver', type: 'address' }],
  },
] as const satisfies Abi;

/**
 * Read an ENSIP-24 data record through the Universal Resolver (spec 07 §6.5). Returns the raw
 * bytes value, or "0x" when unset. Decode with the ENSIP-28 helpers in ./ensip28.
 */
export async function getEnsData(
  client: PublicClient,
  name: string,
  key: string,
  universalResolver: Address = ENS_SEPOLIA.universalResolver as Address,
): Promise<Hex> {
  const inner = encodeFunctionData({
    abi: RESOLVER_ABI, functionName: 'data', args: [namehash(normalize(name)), key],
  });
  const [result] = await client.readContract({
    address: universalResolver, abi: UNIVERSAL_RESOLVER_ABI, functionName: 'resolve',
    args: [dnsEncode(name), inner],
  });
  if (!result || result === '0x') return '0x';
  const [value] = decodeAbiParameters([{ type: 'bytes' }], result);
  return (value as Hex) ?? '0x';
}
