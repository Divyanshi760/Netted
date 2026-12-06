/**
 * Dashboard config. Everything here is a PUBLIC value — contract/account addresses, a public RPC,
 * a public mirror node, the audit topic id. No keys, ever. All overridable via NEXT_PUBLIC_* env.
 *
 * Defaults are the live Hedera-testnet / Sepolia deployment (HANDOFF.md, data/ens-setup.json).
 * The dashboard is read-only: it never signs or submits a transaction.
 */

export const config = {
  // --- Hedera testnet ---
  hederaMirrorUrl: (process.env.NEXT_PUBLIC_HEDERA_MIRROR_URL || 'https://testnet.mirrornode.hedera.com'),
  hederaRpcUrl: (process.env.NEXT_PUBLIC_HEDERA_RPC_URL || 'https://testnet.hashio.io/api'),
  nettedContractEvm: (process.env.NEXT_PUBLIC_NETTED_CONTRACT || '0x531b0Cbfa16B1509a267dEAFfB5A20ad9B04dEF0'),
  nettedContractId: (process.env.NEXT_PUBLIC_NETTED_CONTRACT_ID || '0.0.11718808'),
  hcsTopicId: (process.env.NEXT_PUBLIC_HCS_TOPIC_ID || '0.0.11727266'),

  // --- Sepolia / ENS ---
  // Public, keyless Sepolia RPC by default. For production, override with a rate-limited key
  // in NEXT_PUBLIC_SEPOLIA_RPC_URL (it is visible to anyone — use a separate, scoped key).
  sepoliaRpcUrl: (process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com'),
  ensParent: (process.env.NEXT_PUBLIC_ENS_PARENT || 'netted.eth'),

  // --- Off-chain links (placeholders until published; override via env) ---
  // Empty strings hide optional links.
  repoUrl: (process.env.NEXT_PUBLIC_REPO_URL || ''),
  videoUrl: (process.env.NEXT_PUBLIC_VIDEO_URL || ''),

  // --- Principals (public addresses) ---
  // The Netted agent: one key, both chains (holds OFFICER/LIQUIDATOR on Hedera, the 5 ENS setters on Sepolia).
  nettedAgentAddress: (process.env.NEXT_PUBLIC_NETTED_AGENT_ADDRESS || '0x1E8224183937621356022d066A628114eFF0d28F'),
  // The human owner of netted.eth and every member name (holds resolver admin).
  ensOwnerAddress: (process.env.NEXT_PUBLIC_ENS_OWNER_ADDRESS || '0x0c36F7e981b298E3744727A5C00fEA37EB598436'),

  // --- Optional live services (health strip only). Unset => treated as offline. ---
  services: {
    'netted-agent': process.env.NEXT_PUBLIC_NETTED_AGENT_URL ?? '',
    agents: process.env.NEXT_PUBLIC_AGENTS_URL ?? '',
    'solver-a': process.env.NEXT_PUBLIC_SOLVER_A_URL ?? '',
    'solver-b': process.env.NEXT_PUBLIC_SOLVER_B_URL ?? '',
    'ens-relay': process.env.NEXT_PUBLIC_ENS_RELAY_URL ?? '',
  } as Record<string, string>,

  pollMs: 10_000,
} as const;

// --- Explorer link builders ---
export const hashscan = {
  tx: (hash: string) => `https://hashscan.io/testnet/transaction/${hash}`,
  topic: (id: string = config.hcsTopicId) => `https://hashscan.io/testnet/topic/${id}`,
  contract: (id: string = config.nettedContractId) => `https://hashscan.io/testnet/contract/${id}`,
  account: (id: string) => `https://hashscan.io/testnet/account/${id}`,
};

export const hcsMessage = (seq: number, id = config.hcsTopicId) =>
  `${config.hederaMirrorUrl}/api/v1/topics/${id}/messages/${seq}`;

export const sepoliaExplorer = {
  address: (addr: string) => `https://eth-sepolia.blockscout.com/address/${addr}`,
  tx: (hash: string) => `https://eth-sepolia.blockscout.com/tx/${hash}`,
};

/** ENS app link for a name (ENSv2 / Sepolia). */
export const ensApp = (name: string) => `https://sepolia.app.ens.domains/${name}`;
