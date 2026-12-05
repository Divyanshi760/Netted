/**
 * ERC-8004 IdentityRegistry ABI (the 0x8004… singleton / ChaosChain reference impl).
 * Only the surface ENSIP-25 needs: register (two overloads), the ERC-721 getters we read
 * back, and the Registered event that carries the assigned agentId. Verified on-chain by
 * simulating register() before any state-changing call (scripts/ensip25-register.ts).
 */
import { type Abi } from 'viem';

export const IDENTITY_REGISTRY_ABI = [
  {
    type: 'function', name: 'register', stateMutability: 'nonpayable',
    inputs: [{ name: 'agentURI', type: 'string' }],
    outputs: [{ name: 'agentId', type: 'uint256' }],
  },
  {
    type: 'function', name: 'register', stateMutability: 'nonpayable',
    inputs: [
      { name: 'agentURI', type: 'string' },
      {
        name: 'metadata', type: 'tuple[]',
        components: [{ name: 'metadataKey', type: 'string' }, { name: 'metadataValue', type: 'bytes' }],
      },
    ],
    outputs: [{ name: 'agentId', type: 'uint256' }],
  },
  {
    type: 'function', name: 'tokenURI', stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ type: 'string' }],
  },
  {
    type: 'function', name: 'ownerOf', stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ type: 'address' }],
  },
  {
    type: 'event', name: 'Registered',
    inputs: [
      { name: 'agentId', type: 'uint256', indexed: true },
      { name: 'agentURI', type: 'string', indexed: false },
      { name: 'owner', type: 'address', indexed: true },
    ],
  },
] as const satisfies Abi;
