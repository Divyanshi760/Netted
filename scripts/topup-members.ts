import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AccountId, Client, PrivateKey, Status, TokenId, TransferTransaction } from '@hashgraph/sdk';
import { createPublicClient, createWalletClient, defineChain, erc20Abi, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { nettedAbi } from '../packages/shared/abis/Netted.ts';
import { readRootEnv } from './env.js';

// Bring each member's deposit to ~65 LCOL and ensure a bounded LUSD approval for settle().
// Deliberately light: spec 04 does the real 8-agent sizing; these become the first four.
const TARGET_LCOL = 65n * 10n ** 8n; // 65 LCOL (8 decimals)
const LUSD_ALLOWANCE = 1_000n * 10n ** 6n; // 1000 LUSD bounded allowance (spec 04 §11.3)
const MEMBERS = ['member-a', 'member-b', 'member-c', 'member-d'] as const;
const APPROVE_GAS = 1_200_000n;
const DEPOSIT_GAS = 1_800_000n;

interface Agent { accountId: string; evm: Hex; privateKey: Hex; }

async function main() {
  const env = readRootEnv();
  const deployer = AccountId.fromString(env.DEPLOYER_ACCOUNT_ID!);
  const deployerKey = PrivateKey.fromStringECDSA(env.DEPLOYER_KEY!.replace(/^0x/i, ''));
  const lcolToken = TokenId.fromString(env.LCOL_TOKEN_ID!);
  const netted = env.NETTED_CONTRACT! as Hex;
  const lcolEvm = env.LCOL_EVM! as Hex;
  const lusdEvm = env.LUSD_EVM! as Hex;
  const rpcUrl = env.HEDERA_RPC_URL || 'https://testnet.hashio.io/api';
  const agents = JSON.parse(readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8')) as Record<string, Agent>;

  const chain = defineChain({ id: 296, name: 'Hedera Testnet', nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
  const pub = createPublicClient({ chain, transport: http(rpcUrl) });
  const client = Client.forTestnet().setOperator(deployer, deployerKey);

  try {
    for (const name of MEMBERS) {
      const a = agents[name];
      const account = privateKeyToAccount(a.privateKey);
      const wallet = createWalletClient({ account, chain, transport: http(rpcUrl) });

      // 1. Deposit top-up (idempotent against on-chain deposit).
      const member = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'getMember', args: [account.address] }) as { deposit: bigint };
      const need = TARGET_LCOL - member.deposit;
      if (need > 0n) {
        await (await new TransferTransaction()
          .addTokenTransfer(lcolToken, deployer, -Number(need))
          .addTokenTransfer(lcolToken, AccountId.fromString(a.accountId), Number(need))
          .execute(client)).getReceipt(client);
        const apHash = await wallet.writeContract({ address: lcolEvm, abi: erc20Abi, functionName: 'approve', args: [netted, need], gas: APPROVE_GAS });
        assert.equal((await pub.waitForTransactionReceipt({ hash: apHash })).status, 'success', `${name} LCOL approve reverted`);
        const dHash = await wallet.writeContract({ address: netted, abi: nettedAbi, functionName: 'addDeposit', args: [need], gas: DEPOSIT_GAS });
        assert.equal((await pub.waitForTransactionReceipt({ hash: dHash })).status, 'success', `${name} addDeposit reverted`);
        console.log(`${name}: +${need} LCOL (addDeposit ${dHash})`);
      } else {
        console.log(`${name}: deposit already ${member.deposit}, skipping top-up`);
      }

      // 2. Bounded LUSD approval for settle() (idempotent against current allowance).
      const allowance = await pub.readContract({ address: lusdEvm, abi: erc20Abi, functionName: 'allowance', args: [account.address, netted] }) as bigint;
      if (allowance < LUSD_ALLOWANCE) {
        const lHash = await wallet.writeContract({ address: lusdEvm, abi: erc20Abi, functionName: 'approve', args: [netted, LUSD_ALLOWANCE], gas: APPROVE_GAS });
        assert.equal((await pub.waitForTransactionReceipt({ hash: lHash })).status, 'success', `${name} LUSD approve reverted`);
        console.log(`${name}: LUSD allowance set to ${LUSD_ALLOWANCE} (${lHash})`);
      } else {
        console.log(`${name}: LUSD allowance already ${allowance}`);
      }

      const after = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'getMember', args: [account.address] }) as { deposit: bigint; creditLimit: bigint };
      console.log(`${name}: deposit=${after.deposit} creditLimit=${after.creditLimit}`);
    }
  } finally {
    client.close();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
