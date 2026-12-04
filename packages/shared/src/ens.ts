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
  keccak256, stringToHex, encodeAbiParameters, toHex,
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

/** PermissionedResolver roles. */
export const RESOLVER_ROLE = {
  SET_ADDRESS: 1n << 0n,
  SET_TEXT: 1n << 4n,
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
  RESOLVER_ROLE.SET_TEXT | adminOf(RESOLVER_ROLE.SET_TEXT);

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
  // TODO (07 §6, Tier 2): add the ENSIP-25/26 identity keys —
  // agent-endpoint[web/a2a], agent-context, agent-registrations — when the Tier 2
  // identity work starts. Feature-flagged off for now; Tier 1 needs none of them.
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
