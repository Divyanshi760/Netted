import assert from 'node:assert/strict';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  AccountCreateTransaction, AccountId, Client, Hbar, PrivateKey, Status, TokenId,
  TransferTransaction,
} from '@hashgraph/sdk';
import { createPublicClient, createWalletClient, defineChain, erc20Abi, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { nettedAbi } from '../packages/shared/abis/Netted.ts';
import { readRootEnv } from './env.js';

// Tier 1 bootstrap (spec 04 section 11, minimal slice for the three-party loop):
// create solver-a + four member accounts, fund them, and join each with a deposit.
const DEPOSIT_LCOL = 10n * 10n ** 8n; // 10 LCOL (8 decimals)
const CASH_LUSD = 2n * 10n ** 6n; // 2 LUSD (6 decimals)
const HBAR_BY_NAME: Record<string, number> = { 'solver-a': 50 };
const DEFAULT_HBAR = 15;
const MEMBERS = ['member-a', 'member-b', 'member-c', 'member-d'] as const;
const EXTRA = ['solver-a'] as const;

const APPROVE_GAS = 1_200_000n;
const JOIN_GAS = 1_800_000n;

const dataPath = new URL('../data/agents.json', import.meta.url);
const lockPath = new URL('../.env.bootstrap.lock', import.meta.url);

interface AgentRecord {
  role: string;
  accountId: string;
  evm: `0x${string}`;
  privateKey: `0x${string}`;
  funded?: boolean;
  joined?: boolean;
  creditLimit?: string;
}
type Agents = Record<string, AgentRecord>;

function loadAgents(): Agents {
  try {
    return JSON.parse(readFileSync(dataPath, 'utf8')) as Agents;
  } catch {
    return {};
  }
}

function saveAgents(agents: Agents): void {
  mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
  const tmp = new URL(`../data/agents.json.${randomUUID()}`, import.meta.url);
  writeFileSync(tmp, JSON.stringify(agents, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, dataPath);
}

async function main() {
  const lock = openSync(lockPath, 'wx', 0o600);
  try {
    const env = readRootEnv();
    assert.ok(/^\d+\.\d+\.\d+$/.test(env.DEPLOYER_ACCOUNT_ID ?? ''), 'Set DEPLOYER_ACCOUNT_ID');
    assert.ok(/^(?:0x)?[\da-f]{64}$/i.test(env.DEPLOYER_KEY ?? ''), 'Set DEPLOYER_KEY');
    for (const v of ['LCOL_TOKEN_ID', 'LUSD_TOKEN_ID', 'LCOL_EVM', 'NETTED_CONTRACT']) {
      assert.ok(env[v], `Set ${v} in the root .env`);
    }
    const deployer = AccountId.fromString(env.DEPLOYER_ACCOUNT_ID!);
    const deployerKey = PrivateKey.fromStringECDSA(env.DEPLOYER_KEY!.replace(/^0x/i, ''));
    const lcolToken = TokenId.fromString(env.LCOL_TOKEN_ID!);
    const lusdToken = TokenId.fromString(env.LUSD_TOKEN_ID!);
    const netted = env.NETTED_CONTRACT! as `0x${string}`;
    const lcolEvm = env.LCOL_EVM! as `0x${string}`;
    const rpcUrl = env.HEDERA_RPC_URL || 'https://testnet.hashio.io/api';

    const client = Client.forTestnet().setOperator(deployer, deployerKey);
    const agents = loadAgents();

    const chain = defineChain({
      id: 296,
      name: 'Hedera Testnet',
      nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 },
      rpcUrls: { default: { http: [rpcUrl] } },
    });
    const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });

    try {
      // 1. Create accounts (ECDSA + EVM alias, 10 auto associations).
      for (const name of [...EXTRA, ...MEMBERS]) {
        if (agents[name]?.accountId) {
          console.log(`${name}: exists ${agents[name].accountId}`);
          continue;
        }
        const priv = PrivateKey.generateECDSA();
        const hbar = HBAR_BY_NAME[name] ?? DEFAULT_HBAR;
        const tx = await new AccountCreateTransaction()
          .setECDSAKeyWithAlias(priv)
          .setInitialBalance(new Hbar(hbar))
          .setMaxAutomaticTokenAssociations(10)
          .freezeWith(client)
          .sign(priv);
        const receipt = await (await tx.execute(client)).getReceipt(client);
        assert.ok(receipt.status === Status.Success && receipt.accountId, `${name} account creation failed`);
        agents[name] = {
          role: name.startsWith('solver') ? 'solver' : 'member',
          accountId: receipt.accountId.toString(),
          evm: `0x${priv.publicKey.toEvmAddress()}`,
          privateKey: `0x${priv.toStringRaw()}`,
        };
        saveAgents(agents);
        console.log(`${name}: created ${agents[name].accountId} (${agents[name].evm}), ${hbar} HBAR`);
      }

      // 2. Fund members with LCOL deposit + LUSD cash from the treasury (deployer).
      for (const name of MEMBERS) {
        const a = agents[name];
        if (a.funded) {
          console.log(`${name}: already funded`);
          continue;
        }
        const to = AccountId.fromString(a.accountId);
        const receipt = await (await new TransferTransaction()
          .addTokenTransfer(lcolToken, deployer, -Number(DEPOSIT_LCOL))
          .addTokenTransfer(lcolToken, to, Number(DEPOSIT_LCOL))
          .addTokenTransfer(lusdToken, deployer, -Number(CASH_LUSD))
          .addTokenTransfer(lusdToken, to, Number(CASH_LUSD))
          .execute(client)).getReceipt(client);
        assert.ok(receipt.status === Status.Success, `${name} token funding failed`);
        a.funded = true;
        saveAgents(agents);
        console.log(`${name}: funded ${DEPOSIT_LCOL} LCOL + ${CASH_LUSD} LUSD`);
      }

      // 3. Each member: bounded approve(LCOL) then join(deposit), via its own EVM account.
      // Status index 15 in Params is minIOUAmount; read positionally so it works whether
      // viem returns the struct as a named object or a tuple.
      const paramsRaw = await publicClient.readContract({ address: netted, abi: nettedAbi, functionName: 'params' }) as Record<string, bigint> & bigint[];
      const minIOUAmount: bigint = paramsRaw.minIOUAmount ?? paramsRaw[15];

      for (const name of MEMBERS) {
        const a = agents[name];
        if (a.joined) {
          console.log(`${name}: already joined, credit ${a.creditLimit}`);
          continue;
        }
        const account = privateKeyToAccount(a.privateKey);
        const wallet = createWalletClient({ account, chain, transport: http(rpcUrl) });

        let member = await publicClient.readContract({ address: netted, abi: nettedAbi, functionName: 'getMember', args: [account.address] }) as { creditLimit: bigint; status: number };
        if (member.status !== 1) {
          const approveHash = await wallet.writeContract({
            address: lcolEvm, abi: erc20Abi, functionName: 'approve', args: [netted, DEPOSIT_LCOL], gas: APPROVE_GAS,
          });
          assert.equal((await publicClient.waitForTransactionReceipt({ hash: approveHash })).status, 'success', `${name} approve reverted`);

          const joinHash = await wallet.writeContract({
            address: netted, abi: nettedAbi, functionName: 'join', args: [DEPOSIT_LCOL], gas: JOIN_GAS,
          });
          assert.equal((await publicClient.waitForTransactionReceipt({ hash: joinHash })).status, 'success', `${name} join reverted`);
          console.log(`${name}: join tx ${joinHash}`);
          member = await publicClient.readContract({ address: netted, abi: nettedAbi, functionName: 'getMember', args: [account.address] }) as { creditLimit: bigint; status: number };
        } else {
          console.log(`${name}: already Active on-chain, recording`);
        }

        const avail = await publicClient.readContract({ address: netted, abi: nettedAbi, functionName: 'availableCredit', args: [account.address] }) as bigint;
        assert.ok(member.status === 1, `${name} not Active after join (status ${member.status})`);
        assert.ok(avail >= minIOUAmount, `${name} available credit ${avail} below minIOUAmount ${minIOUAmount}`);
        a.joined = true;
        a.creditLimit = member.creditLimit.toString();
        saveAgents(agents);
        console.log(`${name}: creditLimit=${member.creditLimit} availableCredit=${avail}`);
      }

      console.log('\nBootstrap complete. minIOUAmount =', minIOUAmount.toString());
      for (const name of MEMBERS) console.log(`  ${name}  ${agents[name].accountId}  ${agents[name].evm}  credit=${agents[name].creditLimit}`);
    } finally {
      client.close();
    }
  } finally {
    closeSync(lock);
    try { unlinkSync(lockPath); } catch { /* ignore */ }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
