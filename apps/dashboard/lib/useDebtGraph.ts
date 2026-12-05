'use client';

import type { Address } from 'viem';
import { nettedAbi } from '@netted/shared/abis/Netted';
import { config } from './config';
import { buildObligationGraph } from './graph';
import { usePolling } from './usePolling';
import { hederaClient } from './viem';

async function loadDebtGraph() {
  const blockNumber = await hederaClient.getBlockNumber();
  const read = { address: config.nettedContractEvm as Address, abi: nettedAbi, blockNumber } as const;
  const count = await hederaClient.readContract({ ...read, functionName: 'iouCount' });
  const obligations = [];
  for (let first = 1n; first <= count; first += 40n) {
    const last = first + 39n < count ? first + 39n : count;
    const page = await hederaClient.readContract({ ...read, functionName: 'getIOUs', args: [first, last] });
    for (const { debtor, creditor, remaining, state } of page) {
      // Open IOUs and unpaid default claims are the only outstanding obligations.
      if (state === 1 || state === 4) {
        obligations.push({ debtor: debtor.toLowerCase(), creditor: creditor.toLowerCase(), remaining, claim: state === 4 });
      }
    }
  }
  return buildObligationGraph(obligations);
}

export function useDebtGraph() {
  return usePolling(loadDebtGraph, config.pollMs * 2);
}
