import { nettedAbi } from '@netted/shared/abis/Netted';
import { BaseError, ContractFunctionRevertedError, createWalletClient, http, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';
import { ExecutionError, type ExecutionAdapter } from './adapter.js';

export function createChainExecution(client: PublicClient, contract: Address, key: string, rpc: string) {
  const account = privateKeyToAccount(`0x${key.replace(/^0x/i, '')}`);
  const wallet = createWalletClient({ account, chain: hederaTestnet, transport: http(rpc, { retryCount: 0, timeout: 8_000 }) });
  const base = { address: contract, abi: nettedAbi as Abi, account } as const;
  const execution: ExecutionAdapter = {
    async execute(action, reasonHash, allowWrite = () => true) {
      const { member } = action;
      const call = (() => {
        switch (action.kind) {
          case 'credit_limit': return { ...base, functionName: 'setCreditLimit', args: [member, action.limit, reasonHash] } as const;
          case 'status': return { ...base, functionName: 'setStatus', args: [member, action.status, reasonHash] } as const;
          case 'bridge_loan': return { ...base, functionName: 'bridgeLoan', args: [member, action.principal, BigInt(action.durationSec), reasonHash] } as const;
          case 'declare_default': return { ...base, functionName: 'declareDefault', args: [action.iouId] } as const;
          case 'liquidation': return { ...base, functionName: 'liquidationSwap', args: [member, action.lcolIn, action.minOut, BigInt(action.deadline), reasonHash] } as const;
          case 'recovery': return { ...base, functionName: 'distributeRecovery', args: [member] } as const;
          case 'write_off': return { ...base, functionName: 'writeOff', args: [action.iouId] } as const;
        }
      })();
      let tx: Hex | undefined;
      try {
        await client.simulateContract(call);
        const estimate = await client.estimateContractGas(call);
        if (!allowWrite()) throw new ExecutionError('Agent paused');
        tx = await wallet.writeContract({ ...call, gas: (estimate * 120n + 99n) / 100n });
        const receipt = await client.waitForTransactionReceipt({ hash: tx, timeout: 25_000 });
        if (receipt.status !== 'success') throw new ExecutionError('Transaction reverted', tx);
        return tx;
      } catch (error) {
        const revert = error instanceof BaseError
          ? error.walk(cause => cause instanceof ContractFunctionRevertedError)
          : undefined;
        throw new ExecutionError(revert instanceof ContractFunctionRevertedError
          ? (revert.data?.errorName ?? 'Contract reverted')
          : error instanceof ExecutionError ? error.message : tx ? 'Receipt unavailable' : 'Transaction submission failed', tx);
      }
    },
  };
  return { address: account.address, execution };
}
