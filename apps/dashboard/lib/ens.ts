/**
 * ENS reads (Sepolia, ENSv2) straight from the browser via the Universal Resolver.
 * Record reads mirror verify-ens.ts exactly. The access-control proof uses read-only
 * simulateContract — no signing, no writes — to show the agent can set the 5 dynamic keys
 * and cannot set anything else, while the owner holds resolver admin.
 *
 * Addresses, role bits, keys and ABIs all come from @netted/shared/ens — never duplicated here.
 */
import { BaseError, ContractFunctionRevertedError, type Address, type Hex, recoverTypedDataAddress } from 'viem';
import { nettedAbi } from '@netted/shared/abis/Netted';
import { namehash } from 'viem/ens';
import {
  ENS_SEPOLIA, ENS_CHAIN_ID, RESOLVER_ABI, RESOLVER_ROLE, ENS_KEYS, AGENT_DYNAMIC_KEYS, COIN_TYPE,
  adminOf, dnsEncode, agentRegistrationKey, getEnsData,
} from '@netted/shared/ens';
import {
  accountsListKey, accountProofKey, decodeAccountsList, decodeAccountProof, consentTypedData,
} from '@netted/shared/ensip28';
import { hederaClient, sepoliaClient } from './viem';
import { config } from './config';

const UR = ENS_SEPOLIA.universalResolver as Address;
const agent = config.nettedAgentAddress as Address;
const owner = config.ensOwnerAddress as Address;

const text = (name: string, key: string) =>
  sepoliaClient.getEnsText({ name, key, universalResolverAddress: UR });
const addr = (name: string, coinType: bigint) =>
  sepoliaClient.getEnsAddress({ name, coinType, universalResolverAddress: UR });

export interface EnsSetup {
  parent: string;
  names: Record<string, { resolver: Address; member: boolean; role: string }>;
}

export async function loadEnsSetup(): Promise<EnsSetup> {
  const res = await fetch('/ens-setup.json', { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error('ens-setup.json missing');
  return (await res.json()) as EnsSetup;
}

export interface MemberRecords {
  label: string;
  name: string;
  resolver?: Address;
  failedReads?: number;
  role: string | null;
  status: string | null;
  creditLimit: string | null; // decimal LUSD string, as stored
  outstanding: string | null;
  deposit: string | null; // decimal LCOL string
  updatedAt: string | null; // unix seconds string
  hederaEvm: string | null;
  hederaAccount: string | null;
}

/** Read the parent's netted.fleet list (the source of truth for who is a member). */
export async function fetchFleetLabels(): Promise<string[]> {
  const csv = await text(config.ensParent, ENS_KEYS.fleet);
  return csv ? csv.split(',').map((s) => s.trim()).filter(Boolean) : [];
}

/** Read every live record the dashboard shows for one member. */
export async function fetchMemberRecords(label: string, resolver?: Address): Promise<MemberRecords> {
  const name = `${label}.${config.ensParent}`;
  const reads = await Promise.allSettled([
    text(name, ENS_KEYS.role),
    text(name, ENS_KEYS.status),
    text(name, ENS_KEYS.creditLimit),
    text(name, ENS_KEYS.outstanding),
    text(name, ENS_KEYS.deposit),
    text(name, ENS_KEYS.updatedAt),
    addr(name, BigInt(COIN_TYPE.hederaEvm)),
    text(name, ENS_KEYS.hederaAccount),
  ]);
  const [role, status, creditLimit, outstanding, deposit, updatedAt, hederaEvm, hederaAccount] =
    reads.map(read => read.status === 'fulfilled' ? read.value : null);
  return {
    label, name, resolver, role, status, creditLimit, outstanding, deposit, updatedAt, hederaEvm, hederaAccount,
    failedReads: reads.filter(read => read.status === 'rejected').length,
  };
}

export interface AccessProof {
  label: string;
  name: string;
  resolver: Address;
  /** agent holds NO blanket SET_TEXT root role (scoped, not god-mode). */
  noBlanketWrite: boolean | null;
  /** each of the 5 dynamic keys: can the agent setText it? (all should be true) */
  grantedKeys: { key: string; canSet: boolean | null }[];
  /** a non-granted key ("description") must revert for the agent. */
  descriptionReverts: boolean | null;
  /** owner holds the SET_TEXT admin role (what lets it grant the 5 setters). */
  ownerHasAdmin: boolean | null;
}

async function canSet(resolver: Address, fullName: string, key: string, account: Address): Promise<boolean | null> {
  try {
    await sepoliaClient.simulateContract({
      address: resolver, abi: RESOLVER_ABI, functionName: 'setText',
      args: [dnsEncode(fullName), key, 'x'], account,
    });
    return true;
  } catch (e) {
    // Transport failures must remain unknown, even if viem wraps them as contract execution errors.
    return e instanceof BaseError && e.walk(cause => cause instanceof ContractFunctionRevertedError) ? false : null;
  }
}

async function hasRoot(resolver: Address, roleBitmap: bigint, account: Address): Promise<boolean | null> {
  try {
    return (await sepoliaClient.readContract({
      address: resolver, abi: RESOLVER_ABI, functionName: 'hasRootRoles', args: [roleBitmap, account],
    })) as boolean;
  } catch {
    return null;
  }
}

/** Run the full live access-control proof for one member resolver. */
export async function fetchAccessProof(label: string, resolver: Address): Promise<AccessProof> {
  const name = `${label}.${config.ensParent}`;
  const [blanket, descriptionCanSet, ownerAdmin, ...keyResults] = await Promise.all([
    hasRoot(resolver, RESOLVER_ROLE.SET_TEXT, agent),
    canSet(resolver, name, 'description', agent),
    hasRoot(resolver, adminOf(RESOLVER_ROLE.SET_TEXT), owner),
    ...AGENT_DYNAMIC_KEYS.map((key) => canSet(resolver, name, key, agent)),
  ]);
  return {
    label, name, resolver,
    noBlanketWrite: blanket === null ? null : !blanket,
    grantedKeys: AGENT_DYNAMIC_KEYS.map((key, i) => ({ key, canSet: keyResults[i] })),
    descriptionReverts: descriptionCanSet === null ? null : !descriptionCanSet,
    ownerHasAdmin: ownerAdmin,
  };
}

// --- ENSIP-25: ERC-8004 agent-registry verification -------------------------

interface Erc8004File {
  registry: Address;
  registry7930: Hex;
  chainId: number;
  agents: Record<string, { agentId: string; registerTx?: Hex; recordTx?: Hex }>;
}

export interface AgentRegistration {
  name: string;
  label: string;
  agentId: string;
  registry: Address;
  key: string; // the full agent-registration[<registry>][<agentId>] record key
  value: string | null; // live read-back; "1" means verified
  verified: boolean | null; // value === "1"
  registerTx?: Hex;
  recordTx?: Hex;
}

/** Load the registration manifest written by scripts/ensip25-register.ts (served from /public). */
export async function loadErc8004(): Promise<Erc8004File | null> {
  const res = await fetch('/erc8004.json', { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) return null;
  return (await res.json()) as Erc8004File;
}

/**
 * For each registered name, rebuild the ENSIP-25 record key from the manifest's ERC-7930 registry
 * + agentId and read the record back live through the Universal Resolver. "1" ⇒ verified.
 */
export async function fetchAgentRegistrations(): Promise<AgentRegistration[]> {
  const file = await loadErc8004();
  if (!file) return [];
  const entries = Object.entries(file.agents);
  return Promise.all(
    entries.map(async ([name, info]) => {
      const key = agentRegistrationKey(file.registry7930, info.agentId);
      const value = await text(name, key);
      return {
        name,
        label: name.split('.')[0],
        agentId: info.agentId,
        registry: file.registry,
        key,
        value,
        verified: value === null ? null : value === '1',
        registerTx: info.registerTx,
        recordTx: info.recordTx,
      };
    }),
  );
}

// --- Regrow lineage (pruned member -> spawned replacement) --------------------

export interface LineageEntry {
  pruned: string;                 // pruned member label
  prunedStatus: string | null;    // should read 'pruned'
  replacement: string | null;     // the spawned name (netted.replaces -> pruned)
  replacementStatus: string | null;
  replacementJoined: boolean | null;     // active/at_risk on-chain, vs spawned-but-not-joined
  replacementHederaEvm: string | null;
}

/** Read the regrow lineage from ENS: netted.pruned on the parent, matched to replacements via netted.replaces. */
export async function fetchLineage(): Promise<LineageEntry[]> {
  const prunedCsv = await text(config.ensParent, ENS_KEYS.pruned);
  const prunedLabels = prunedCsv ? prunedCsv.split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (prunedLabels.length === 0) return [];
  const fleet = await fetchFleetLabels();
  const pairs = await Promise.all(fleet.map(async (l) => [l, await text(`${l}.${config.ensParent}`, ENS_KEYS.replaces)] as const));
  const replacementOf = new Map<string, string>(); // prunedLabel -> replacement label
  for (const [l, r] of pairs) if (r) replacementOf.set(r, l);
  return Promise.all(prunedLabels.map(async (label) => {
    const repl = replacementOf.get(label) ?? null;
    const prunedStatus = await text(`${label}.${config.ensParent}`, ENS_KEYS.status);
    let replacementStatus: string | null = null;
    let replacementHederaEvm: string | null = null;
    if (repl) {
      const name = `${repl}.${config.ensParent}`;
      [replacementStatus, replacementHederaEvm] = await Promise.all([
        text(name, ENS_KEYS.status),
        addr(name, BigInt(COIN_TYPE.hederaEvm)),
      ]);
    }
    const member = replacementHederaEvm ? await hederaClient.readContract({
      address: config.nettedContractEvm as Address, abi: nettedAbi,
      functionName: 'getMember', args: [replacementHederaEvm as Address],
    }).catch(() => null) : null;
    const replacementJoined = member ? member.joinedAt !== 0n : null;
    return { pruned: label, prunedStatus, replacement: repl, replacementStatus, replacementJoined, replacementHederaEvm };
  }));
}

// --- ENSIP-28 linked accounts (live) -----------------------------------------

export interface LinkedAccount {
  name: string;
  chainId: number;
  account: string;
  expiresAt: number;      // unix seconds
  expired: boolean;
  withinMaxValidity: boolean; // <= 2 years out (ENSIP-28 cap)
  signatureValid: boolean | null; // ecrecover(consent) === account
}

const ENSIP28_NAMES = ['netted-agent', 'editor-2'];
const ENSIP28_CHAINS = [11155111n, 296n];
const TWO_YEARS = 2 * 365 * 24 * 3600;

/** Read every ENSIP-28 account listing + proof for the known names, verifying each via ecrecover. */
export async function fetchLinkedAccounts(): Promise<LinkedAccount[]> {
  const out: LinkedAccount[] = [];
  const now = Math.floor(Date.now() / 1000);
  for (const label of ENSIP28_NAMES) {
    const name = `${label}.${config.ensParent}`;
    const node = namehash(name);
    for (const chainId of ENSIP28_CHAINS) {
      const listRaw = await getEnsData(sepoliaClient, name, accountsListKey(chainId));
      const accounts = decodeAccountsList(listRaw);
      for (const account of accounts) {
        let expiresAt = 0, signatureValid: boolean | null = null;
        try {
          const proof = decodeAccountProof(await getEnsData(sepoliaClient, name, accountProofKey(chainId, account)));
          expiresAt = Number(proof.expiresAt);
          const consent = { node, accountChainId: chainId, account, expiresAt: proof.expiresAt };
          const recovered = await recoverTypedDataAddress({ ...consentTypedData(consent, ENS_CHAIN_ID), signature: proof.signature });
          signatureValid = recovered.toLowerCase() === account.toLowerCase();
        } catch { signatureValid = null; }
        out.push({
          name, chainId: Number(chainId), account, expiresAt,
          expired: expiresAt !== 0 && expiresAt <= now,
          withinMaxValidity: expiresAt !== 0 && expiresAt - now <= TWO_YEARS,
          signatureValid,
        });
      }
    }
  }
  return out;
}

export const DYNAMIC_KEYS = AGENT_DYNAMIC_KEYS as readonly string[];
export type { Hex };
