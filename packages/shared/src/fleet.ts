/**
 * FleetDirectory (spec 07 section 8.1): discover the fleet through ENS, never a hard-coded list.
 * The ENS implementation reads `netted.fleet` on the parent and each label's records through the
 * ENSv2 Universal Resolver. A memory implementation backs the sim and tests.
 */
import type { Address, PublicClient } from 'viem';
import { normalize } from 'viem/ens';
import { ENS_KEYS, ENS_SEPOLIA, COIN_TYPE, REGISTRY_ABI } from './ens.js';

export interface FleetEntry {
  label: string;
  name: string;
  role: string;
  evm: Address;
  hederaAccount: string;
  capabilities: string[];
  x402Base: string;
  status: string;
  schemes: string[];
}

export interface FleetDirectory {
  members(): Promise<FleetEntry[]>; // active / at-risk members from netted.fleet
  sellersOf(serviceId: string): Promise<FleetEntry[]>;
  resolve(label: string): Promise<FleetEntry | null>; // any name, including services and pruned
}

const ZERO = '0x0000000000000000000000000000000000000000';
const csv = (v: string | null | undefined): string[] => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);

export interface EnsFleetOptions {
  client: PublicClient; // a Sepolia public client
  parent: string; // ENS_PARENT, e.g. "netted.eth"
  universalResolver?: Address; // defaults to the ENSv2 Sepolia Universal Resolver
  subregistry?: Address; // the parent's subregistry; enables the existence check in resolve()
  cacheMs?: number; // default 30000
}

export function createEnsFleetDirectory(opts: EnsFleetOptions): FleetDirectory {
  const ur = (opts.universalResolver ?? ENS_SEPOLIA.universalResolver) as Address;
  const cacheMs = opts.cacheMs ?? 30_000;
  const text = (name: string, key: string) =>
    opts.client.getEnsText({ name: normalize(name), key, universalResolverAddress: ur });
  const addr = (name: string, coinType: bigint) =>
    opts.client.getEnsAddress({ name: normalize(name), coinType, universalResolverAddress: ur });

  async function readEntry(label: string): Promise<FleetEntry | null> {
    const name = `${label}.${opts.parent}`;
    const [role, caps, x402, status, schemes, hedera, evm] = await Promise.all([
      text(name, ENS_KEYS.role),
      text(name, ENS_KEYS.capabilities),
      text(name, ENS_KEYS.x402Endpoint),
      text(name, ENS_KEYS.status),
      text(name, ENS_KEYS.paymentSchemes),
      text(name, ENS_KEYS.hederaAccount),
      addr(name, BigInt(COIN_TYPE.hederaEvm)),
    ]);
    if (!evm && !role) return null;
    return {
      label,
      name,
      role: role ?? '',
      evm: (evm ?? ZERO) as Address,
      hederaAccount: hedera ?? '',
      capabilities: csv(caps),
      x402Base: x402 ?? '',
      status: status ?? '',
      schemes: csv(schemes),
    };
  }

  let cache: { at: number; entries: FleetEntry[] } | null = null;

  async function members(): Promise<FleetEntry[]> {
    if (cache && Date.now() - cache.at < cacheMs) return cache.entries;
    const labels = csv(await text(opts.parent, ENS_KEYS.fleet));
    const entries = (await Promise.all(labels.map(readEntry)))
      .filter((e): e is FleetEntry => e !== null)
      .filter((e) => e.status === 'active' || e.status === 'at_risk');
    cache = { at: Date.now(), entries };
    return entries;
  }

  async function sellersOf(serviceId: string): Promise<FleetEntry[]> {
    return (await members()).filter((e) => e.capabilities.includes(serviceId));
  }

  async function resolve(label: string): Promise<FleetEntry | null> {
    // Existence must be checked on the subregistry, not by resolving: the Universal Resolver
    // falls back to the parent's resolver for an unregistered label (spec 07 section 4).
    if (opts.subregistry) {
      const r = await opts.client.readContract({
        address: opts.subregistry, abi: REGISTRY_ABI, functionName: 'getResolver', args: [label],
      });
      if (!r || r === ZERO) return null;
    }
    return readEntry(label);
  }

  return { members, sellersOf, resolve };
}

export function createMemoryFleetDirectory(entries: FleetEntry[]): FleetDirectory {
  const active = () => entries.filter((e) => e.status === 'active' || e.status === 'at_risk');
  return {
    members: async () => active(),
    sellersOf: async (serviceId) => active().filter((e) => e.capabilities.includes(serviceId)),
    resolve: async (label) => entries.find((e) => e.label === label) ?? null,
  };
}
