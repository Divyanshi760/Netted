/**
 * Performs one Sepolia write and waits its receipt. Writes are driven one at a time by the drain
 * loop (one signer, one nonce). Each write is a multicall of setText calls on that name's resolver.
 * No retries: a thrown write is reported to the queue as a failure.
 */
import {
  encodeFunctionData, formatEther, type Account, type Address, type Hex, type PublicClient, type WalletClient,
} from 'viem';
import { RESOLVER_ABI, dnsEncode } from '@netted/shared';
import type { EnsUpdated } from '@netted/shared';
import { formatRecords, type MemberRecords } from './sync.js';
import type { GuardMode, QueuedWrite } from './queue.js';

/** Below this balance the relay drops to status-only writes. */
export const LOW_BALANCE_WEI = 20_000_000_000_000_000n; // 0.02 ETH

export function buildSetTextCalls(name: string, values: Record<string, string>): Hex[] {
  const dns = dnsEncode(name);
  return Object.entries(values).map(([key, value]) =>
    encodeFunctionData({ abi: RESOLVER_ABI, functionName: 'setText', args: [dns, key, value] }));
}

export interface WriterDeps {
  wallet: WalletClient;
  publicClient: PublicClient;
  account: Account;
  chain: WalletClient['chain'];
  resolverOf: (name: string) => Promise<Address>;
  lowBalanceWei?: bigint;
}

export interface Writer {
  write(batch: QueuedWrite): Promise<EnsUpdated>;
  balanceWei(): Promise<bigint>;
  guardMode(): Promise<GuardMode>;
}

export function createWriter(deps: WriterDeps): Writer {
  const threshold = deps.lowBalanceWei ?? LOW_BALANCE_WEI;

  async function balanceWei(): Promise<bigint> {
    return deps.publicClient.getBalance({ address: deps.account.address });
  }

  async function guardMode(): Promise<GuardMode> {
    return (await balanceWei()) < threshold ? 'status-only' : 'normal';
  }

  async function write(batch: QueuedWrite): Promise<EnsUpdated> {
    const resolver = await deps.resolverOf(batch.name);
    const values = formatRecords(batch.records as Partial<MemberRecords>);
    const calls = buildSetTextCalls(batch.name, values);
    const hash = await deps.wallet.writeContract({
      address: resolver, abi: RESOLVER_ABI, functionName: 'multicall', args: [calls],
      account: deps.account, chain: deps.chain,
    });
    const receipt = await deps.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`ENS write reverted for ${batch.name} (${hash})`);
    return { name: batch.name, records: values, txHash: hash, blockNumber: receipt.blockNumber.toString() };
  }

  return { write, balanceWei, guardMode };
}

export const formatBalanceEth = (wei: bigint): string => formatEther(wei);
