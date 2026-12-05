/**
 * ENSIP-28: ENS Name Owned Accounts (docs.ens.domains/ensip/28). A name lists multiple
 * accounts per chain, each with an EIP-712 consent proof signed by that account's key.
 *
 *   listing key: accounts[<chainId>]             value: abi.encode(address a1, address a2, …)
 *   proof key:   accounts[<chainId>][0x<addr>]   value: abi.encode(uint256 expiresAt, bytes signature)
 *
 * Both are ENSIP-24 data records, written via the resolver's setData(name, key, bytes). The
 * consent is signed over the Consent struct below; the EIP-712 domain carries NO
 * verifyingContract — no single contract verifies these proofs. The domain chainId is the
 * chain the name's records live on (Sepolia); accountChainId is the listed account's chain.
 */
import {
  type Address, type Hex, type TypedDataDomain,
  encodeAbiParameters, decodeAbiParameters, hashTypedData, getAddress,
} from 'viem';

export const CONSENT_EIP712_NAME = 'ENS Name Owned Accounts';
export const CONSENT_EIP712_VERSION = '1';

/** keccak256("Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)") — from ENSIP-28. */
export const CONSENT_TYPEHASH =
  '0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d' as Hex;

export const CONSENT_TYPES = {
  Consent: [
    { name: 'node', type: 'bytes32' },
    { name: 'accountChainId', type: 'uint256' },
    { name: 'account', type: 'address' },
    { name: 'expiresAt', type: 'uint256' },
  ],
} as const;

export interface Consent {
  node: Hex;              // namehash of the listing ENS name
  accountChainId: bigint; // the chain the listed account is on
  account: Address;       // the listed account
  expiresAt: bigint;      // MUST equal the proof record's expiresAt
}

/** EIP-712 domain for ENSIP-28 consents. recordsChainId = the chain the name's records live on. */
export function consentDomain(recordsChainId: bigint | number): TypedDataDomain {
  return { name: CONSENT_EIP712_NAME, version: CONSENT_EIP712_VERSION, chainId: Number(recordsChainId) };
}

/** The full EIP-712 payload to pass to signTypedData / verifyTypedData. */
export function consentTypedData(consent: Consent, recordsChainId: bigint | number) {
  return {
    domain: consentDomain(recordsChainId),
    types: CONSENT_TYPES,
    primaryType: 'Consent' as const,
    message: consent,
  };
}

/** EIP-712 digest for a consent (what the account's key signs). */
export function hashConsent(consent: Consent, recordsChainId: bigint | number): Hex {
  return hashTypedData(consentTypedData(consent, recordsChainId));
}

// --- record keys (ENSIP-28 §"Record Key Format") ---
export const accountsListKey = (chainId: bigint | number): string =>
  `accounts[${BigInt(chainId).toString(10)}]`;
export const accountProofKey = (chainId: bigint | number, account: Address): string =>
  `accounts[${BigInt(chainId).toString(10)}][${account.toLowerCase()}]`;

// --- record value encoding (ENSIP-28 §"Record Value Encoding") ---

/** accounts[<chainId>] = abi.encode(address a1, address a2, …) — consecutive words, no array header. */
export function encodeAccountsList(accounts: Address[]): Hex {
  return encodeAbiParameters(accounts.map(() => ({ type: 'address' as const })), accounts);
}
export function decodeAccountsList(value: Hex | null | undefined): Address[] {
  if (!value || value === '0x') return [];
  const n = (value.length - 2) / 64;
  const params = Array.from({ length: n }, () => ({ type: 'address' as const }));
  return decodeAbiParameters(params, value).map((a) => getAddress(a as Address));
}

/** accounts[<chainId>][<account>] = abi.encode(uint256 expiresAt, bytes signature). */
export function encodeAccountProof(expiresAt: bigint, signature: Hex): Hex {
  return encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], [expiresAt, signature]);
}
export function decodeAccountProof(value: Hex): { expiresAt: bigint; signature: Hex } {
  const [expiresAt, signature] = decodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], value);
  return { expiresAt: expiresAt as bigint, signature: signature as Hex };
}

// --- generic record diff (reused for setData / setText sync) ---

export interface RecordWrite { key: string; value: Hex }

/**
 * Diff desired records against what's currently on-chain; return only the ones that changed
 * (case-insensitive hex compare). An absent/empty current value is treated as "0x".
 */
export function diffDataRecords(
  current: Record<string, Hex | null | undefined>,
  desired: RecordWrite[],
): RecordWrite[] {
  return desired.filter((d) => (current[d.key] || '0x').toLowerCase() !== d.value.toLowerCase());
}
