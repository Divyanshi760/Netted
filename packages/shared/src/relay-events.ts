import type { Hex } from 'viem';

export const ENS_UPDATED = 'ens.updated';

/** Emitted once a member's record write is confirmed on Sepolia. */
export interface EnsUpdated {
  name: string;
  records: Record<string, string>; // written netted.* keys → values
  txHash: Hex;
  blockNumber: string; // decimal string (bigints don't survive JSON)
}
