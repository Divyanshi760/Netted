import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { AccountCreateTransaction, Client, Hbar, PrivateKey, TokenAssociateTransaction, TransactionId, TransactionReceiptQuery, TransferTransaction } from '@hashgraph/sdk';
import { erc20Abi, getAddress, keccak256, toHex, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { customerAndData, members } from '../packages/shared/src/fleet-catalog.ts';
import { makeTestnet, type Member } from './testnet.js';

type Agent = Member & { role?: string; ens?: string; pendingCreate?: string };
const path = new URL('../data/agents.json', import.meta.url);
const lockPath = new URL('../.env.bootstrap.lock', import.meta.url);
const check = process.argv.includes('--check');
const { env, publicClient, wallet, read, contract, asset } = makeTestnet();
const lcol = getAddress(env.LCOL_EVM!);
const deployer = env.DEPLOYER_ACCOUNT_ID!;
const key = (raw: string) => PrivateKey.fromStringECDSA(raw.replace(/^0x/i, ''));
const client = Client.forTestnet().setOperator(deployer, key(env.DEPLOYER_KEY!));
const officerKey = `0x${env.NETTED_AGENT_KEY!.replace(/^0x/i, '')}` as Hex;
const officer = wallet(officerKey);
const mirror = env.HEDERA_MIRROR_URL || 'https://testnet.mirrornode.hedera.com';
const tokenIds = [env.LUSD_TOKEN_ID!, env.LCOL_TOKEN_ID!];
const lusd = (value: number) => BigInt(value) * 1_000_000n;
const collateral = (value: number) => BigInt(value) * 100_000_000n;
const memberState = (address: Address) =>
  publicClient.readContract({ ...read, functionName: 'getMember', args: [address] });
const balance = (token: Address, address: Address) =>
  publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [address] });
const allowance = (token: Address, address: Address) =>
  publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [address, contract] });

async function eventually<T>(readValue: () => Promise<T>, condition: (value: T) => boolean, label: string) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const value = await readValue();
    if (condition(value)) return value;
    await sleep(1_500);
  }
  throw new Error(`${label} did not reach its expected state`);
}

async function mirrorRead<T>(endpoint: string) {
  const response = await fetch(new URL(endpoint, mirror), { signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return undefined;
  assert.ok(response.ok, `Mirror returned HTTP ${response.status}`);
  return await response.json() as T;
}

async function confirmed(hash: Hex, label: string) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 30_000 });
  assert.equal(receipt.status, 'success', `${label}: ${hash}`);
  console.log(label, hash);
}

async function ensureCash(agent: Agent, token: Address, tokenId: string, target: bigint) {
  const current = await balance(token, agent.evm);
  if (current >= target) return;
  const added = target - current;
  const response = await new TransferTransaction()
    .addTokenTransfer(tokenId, deployer, -added)
    .addTokenTransfer(tokenId, agent.accountId, added)
    .execute(client);
  const receipt = await response.getReceipt(client);
  assert.equal(receipt.status.toString(), 'SUCCESS');
  console.log('Funded', agent.role, tokenId, added.toString(), response.transactionId.toString());
  await eventually(() => balance(token, agent.evm), (amount) => amount >= target, `${agent.role} token balance`);
}

async function ensureAssociations(agent: Agent) {
  const associations = async () => (await mirrorRead<{ tokens: { token_id: string }[] }>(
    `/api/v1/accounts/${agent.accountId}/tokens?limit=100`,
  ))?.tokens.map(({ token_id }) => token_id) ?? [];
  const associated = await associations();
  const missing = tokenIds.filter((id) => !associated.includes(id));
  if (!missing.length) return;
  const tx = await new TokenAssociateTransaction().setAccountId(agent.accountId).setTokenIds(missing)
    .freezeWith(client).sign(key(agent.privateKey));
  try {
    const response = await tx.execute(client);
    assert.equal((await response.getReceipt(client)).status.toString(), 'SUCCESS');
    console.log('Associated', agent.role, response.transactionId.toString());
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT')) throw error;
  }
  await eventually(associations, (ids) => tokenIds.every((id) => ids.includes(id)), `${agent.role} associations`);
}

async function main() {
  const lock = check ? undefined : openSync(lockPath, 'wx', 0o600);
  try {
    const agents = JSON.parse(readFileSync(path, 'utf8')) as Record<string, Agent>;
    function save() {
      const tmp = new URL(`${path.href}.${randomUUID()}`);
      writeFileSync(tmp, JSON.stringify(agents, null, 2) + '\n', { mode: 0o600 });
      renameSync(tmp, path);
    }
    const [params, spot, officerRole] = await Promise.all([
      publicClient.readContract({ ...read, functionName: 'params' }),
      publicClient.readContract({ ...read, functionName: 'collateralPrice' }),
      publicClient.readContract({ ...read, functionName: 'OFFICER_ROLE' }),
    ]);
    assert.equal(await publicClient.readContract({ ...read, functionName: 'hasRole', args: [officerRole, officer.account.address] }), true);
    console.log('Pool spot (LUSD base units per LCOL):', spot.toString());
    const targetCredit = (deposit: bigint) => (deposit * spot / 100_000_000n) * BigInt(params[0]) / 10_000n;

    const prior = await Promise.all(members.filter(({ account }) => !!agents[account]?.accountId).map(async (entry) => {
      const agent = agents[entry.account];
      const [onchain, cash, open] = await Promise.all([
        memberState(agent.evm), balance(asset, agent.evm),
        publicClient.readContract({ ...read, functionName: 'getOpenDebtorIOUs', args: [agent.evm] }),
      ]);
      console.log(entry.label, { deposit: String(onchain.deposit), cash: String(cash), credit: String(onchain.creditLimit), status: onchain.status, open: open.map(String) });
      return { entry, onchain, cash, open };
    }));
    if (check) {
      const treasury = await mirrorRead<{ balance: { balance: number } }>(`/api/v1/accounts/${deployer}`);
      console.log('Treasury HBAR:', (treasury?.balance.balance ?? 0) / 100_000_000);
      console.log('Missing:', [...members, ...customerAndData].filter(({ account }) => !agents[account]?.accountId).map(({ label }) => label));
      return;
    }
    for (const { entry, onchain, cash, open } of prior) {
      assert.ok(onchain.status === 0 || onchain.status === 1, `${entry.label} is not eligible for provisioning`);
      assert.equal(onchain.outstanding, 0n, `${entry.label} has outstanding debt`);
      assert.equal(open.length, 0, `${entry.label} has open IOUs`);
      assert.ok(cash <= lusd(entry.cash), `${entry.label} holds more than the catalog cash balance`);
    }

    const existingMembers = members.filter(({ account }) => account.startsWith('member-'));
    const newMembers = members.filter(({ account }) => !account.startsWith('member-'));
    for (const entry of [...newMembers, ...customerAndData, ...existingMembers]) {
      let agent = agents[entry.account];
      if (!agent) {
        assert.equal(entry.account, entry.label, `Missing existing member ${entry.label}`);
        const signer = PrivateKey.generateECDSA();
        const id = TransactionId.generate(deployer);
        agent = { role: entry.label, evm: `0x${signer.publicKey.toEvmAddress()}`, privateKey: `0x${signer.toStringRaw()}`, accountId: '', pendingCreate: id.toString() };
        agents[entry.account] = agent;
        save();
        const tx = await new AccountCreateTransaction().setTransactionId(id).setECDSAKeyWithAlias(signer)
          .setInitialBalance(new Hbar(15)).setMaxAutomaticTokenAssociations(10).freezeWith(client).sign(signer);
        await tx.execute(client);
      }
      if (!agent.accountId) {
        assert.ok(agent.pendingCreate, `Missing create transaction ID for ${entry.label}`);
        const receipt = await new TransactionReceiptQuery().setTransactionId(TransactionId.fromString(agent.pendingCreate)).execute(client);
        assert.equal(receipt.status.toString(), 'SUCCESS');
        assert.ok(receipt.accountId);
        agent.accountId = receipt.accountId.toString();
        console.log('Created', entry.label, agent.accountId, agent.evm, agent.pendingCreate);
        delete agent.pendingCreate;
        save();
      }
      assert.equal(privateKeyToAccount(agent.privateKey).address.toLowerCase(), agent.evm.toLowerCase());
      const identity = await eventually(() => mirrorRead<{ evm_address: string }>(`/api/v1/accounts/${agent.accountId}`), (record) => !!record, `${entry.label} identity`);
      assert.equal(identity?.evm_address.toLowerCase(), agent.evm.toLowerCase());
      agent.role = entry.label;
      agent.ens = `${entry.label}.${env.ENS_PARENT || 'netted.eth'}`;
      save();
      await ensureAssociations(agent);
      await ensureCash(agent, asset, tokenIds[0], lusd(entry.cash));
      if (!('deposit' in entry)) {
        assert.equal(await balance(asset, agent.evm), lusd(entry.cash));
        assert.equal((await memberState(agent.evm)).status, 0);
        continue;
      }

      const targetDeposit = collateral(entry.deposit);
      const signer = wallet(agent.privateKey);
      let current = await memberState(agent.evm);
      if (current.deposit < targetDeposit) {
        const added = targetDeposit - current.deposit;
        await ensureCash(agent, lcol, tokenIds[1], added);
        if (await allowance(lcol, agent.evm) !== added) {
          await confirmed(await signer.writeContract({ address: lcol, abi: erc20Abi, functionName: 'approve', args: [contract, added], gas: 1_200_000n }), `${entry.label} LCOL approval`);
        }
        await confirmed(await signer.writeContract({ ...read, functionName: current.status === 0 ? 'join' : 'addDeposit', args: [added], gas: 1_800_000n }), `${entry.label} deposit`);
      } else if (current.deposit > targetDeposit) {
        assert.equal(current.outstanding, 0n);
        await confirmed(await signer.writeContract({ ...read, functionName: 'withdrawDeposit', args: [current.deposit - targetDeposit], gas: 1_800_000n }), `${entry.label} withdrawal`);
      }
      current = await eventually(() => memberState(agent.evm), (value) => value.status === 1 && value.deposit === targetDeposit, `${entry.label} deposit`);
      if (await allowance(asset, agent.evm) !== lusd(1000)) {
        await confirmed(await signer.writeContract({ address: asset, abi: erc20Abi, functionName: 'approve', args: [contract, lusd(1000)], gas: 1_200_000n }), `${entry.label} LUSD approval`);
      }

      const target = targetCredit(targetDeposit);
      const reason = keccak256(toHex('Spec 04 fleet bootstrap: base collateral credit'));
      while (current.creditLimit !== target) {
        const proportional = current.creditLimit * BigInt(params[3]) / 10_000n;
        const step = proportional > params[4] ? proportional : params[4];
        const ceiling = current.creditLimit + step;
        const next = target < ceiling ? target : ceiling;
        const collateralValue = await publicClient.readContract({ ...read, functionName: 'collateralValue', args: [agent.evm] });
        assert.ok(next <= collateralValue * BigInt(params[1]) / 10_000n);
        await confirmed(await officer.writeContract({ ...read, functionName: 'setCreditLimit', args: [agent.evm, next, reason], gas: 500_000n }), `${entry.label} credit ${next}`);
        current = await eventually(() => memberState(agent.evm), (value) => value.creditLimit === next, `${entry.label} credit`);
      }
      assert.equal(await balance(asset, agent.evm), lusd(entry.cash));
      console.log('Ready', entry.label, agent.accountId, 'deposit', String(current.deposit), 'credit', String(current.creditLimit));
    }
  } finally {
    client.close();
    if (lock !== undefined) {
      closeSync(lock);
      unlinkSync(lockPath);
    }
  }
}

await main();
