import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, erc20Abi, getAddress, http, parseEventLogs, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';
import { nettedAbi } from '../packages/shared/abis/Netted.ts';
import { IOU_AUTH_TYPES, NETTED_EIP712_NAME, NETTED_EIP712_VERSION } from '../packages/shared/src/eip712.ts';
import { readRootEnv } from './env.js';

export interface Member { evm: Address; accountId: string; privateKey: Hex }

export function makeTestnet() {
  const env = readRootEnv();
  const contract = getAddress(env.NETTED_CONTRACT!);
  const asset = getAddress(env.LUSD_EVM!);
  const read = { address: contract, abi: nettedAbi } as const;
  const rpc = env.HEDERA_RPC_URL || 'https://testnet.hashio.io/api';
  const publicClient = createPublicClient({ chain: hederaTestnet, transport: http(rpc) });
  const wallet = (key: Hex) => createWalletClient({ account: privateKeyToAccount(key), chain: hederaTestnet, transport: http(rpc) });
  const domain = { name: NETTED_EIP712_NAME, version: NETTED_EIP712_VERSION, chainId: hederaTestnet.id, verifyingContract: contract } as const;
  const agents = JSON.parse(readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8')) as Record<string, Member>;

  const balance = ({ evm }: Member) => publicClient.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [evm] });

  async function issue({ debtor, creditor, amount, ref, dueSeconds }: { debtor: Member; creditor: Member; amount: bigint; ref: Hex; dueSeconds: number }) {
    const now = (await publicClient.getBlock()).timestamp;
    const auth = { debtor: debtor.evm, creditor: creditor.evm, amount, dueAt: now + BigInt(dueSeconds), expiry: now + 60n, nonce: BigInt(`0x${randomBytes(32).toString('hex')}`), refHash: ref };
    const signature = await wallet(debtor.privateKey).signTypedData({ domain, types: IOU_AUTH_TYPES, primaryType: 'IOUAuth', message: auth });
    const hash = await wallet(creditor.privateKey).writeContract({ ...read, functionName: 'issueIOU', args: [auth, signature], gas: 1_200_000n });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, 'success');
    const [event] = parseEventLogs({ abi: nettedAbi, eventName: 'IOUIssued', logs: receipt.logs });
    assert.ok(event);
    return { id: event.args.id, hash };
  }
  return { env, contract, asset, domain, read, publicClient, wallet, agents, balance, issue };
}
