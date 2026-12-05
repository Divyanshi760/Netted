/** Read-only viem clients: Sepolia for ENS, Hedera (Hashio) for contract view calls. */
import { createPublicClient, http, defineChain, type PublicClient } from 'viem';
import { sepolia } from 'viem/chains';
import { config } from './config';

export const hederaTestnet = defineChain({
  id: 296,
  name: 'Hedera Testnet',
  nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 },
  rpcUrls: { default: { http: [config.hederaRpcUrl] } },
  blockExplorers: { default: { name: 'HashScan', url: 'https://hashscan.io/testnet' } },
  testnet: true,
});

export const sepoliaClient: PublicClient = createPublicClient({
  chain: sepolia,
  transport: http(config.sepoliaRpcUrl, { timeout: 7_000, retryCount: 1 }),
});

export const hederaClient: PublicClient = createPublicClient({
  chain: hederaTestnet,
  transport: http(config.hederaRpcUrl, { timeout: 7_000, retryCount: 1 }),
});
