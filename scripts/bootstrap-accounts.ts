import assert from 'node:assert/strict';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { AccountCreateTransaction, AccountId, Client, Hbar, PrivateKey, Status } from '@hashgraph/sdk';
import { createPublicClient, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { nettedAbi } from '../packages/shared/abis/Netted.ts';
import { readRootEnv, updateRootEnv } from './env.js';

// Bootstrap step 1 (spec 04 section 11.1): create the service accounts the member
// bootstrap does not. The netted-agent already exists and is verified here, not created.
const TO_CREATE: { name: string; role: string; hbar: number }[] = [
  { name: 'solver-b', role: 'solver', hbar: 50 },
  { name: 'arb', role: 'arb', hbar: 20 },
];

const dataPath = new URL('../data/agents.json', import.meta.url);
const lockPath = new URL('../.env.bootstrap.lock', import.meta.url);

interface AgentRecord {
  role: string;
  accountId: string;
  evm: Hex;
  privateKey: Hex;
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
    assert.ok(env.NETTED_CONTRACT, 'Set NETTED_CONTRACT');
    const deployer = AccountId.fromString(env.DEPLOYER_ACCOUNT_ID!);
    const deployerKey = PrivateKey.fromStringECDSA(env.DEPLOYER_KEY!.replace(/^0x/i, ''));
    const netted = env.NETTED_CONTRACT! as Hex;
    const rpcUrl = env.HEDERA_RPC_URL || 'https://testnet.hashio.io/api';
    const pub = createPublicClient({ transport: http(rpcUrl) });

    // 1. Verify the agent account — never recreate it.
    assert.ok(env.NETTED_AGENT_KEY && env.NETTED_AGENT_ADDRESS, 'Set NETTED_AGENT_KEY and NETTED_AGENT_ADDRESS');
    const agentDerived = privateKeyToAccount(`0x${env.NETTED_AGENT_KEY!.replace(/^0x/i, '')}` as Hex).address;
    assert.equal(
      agentDerived.toLowerCase(), env.NETTED_AGENT_ADDRESS!.toLowerCase(),
      'NETTED_AGENT_KEY does not derive NETTED_AGENT_ADDRESS — refusing to proceed',
    );
    const officer = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'OFFICER_ROLE' }) as Hex;
    const liquidator = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'LIQUIDATOR_ROLE' }) as Hex;
    const hasOfficer = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'hasRole', args: [officer, agentDerived] });
    const hasLiquidator = await pub.readContract({ address: netted, abi: nettedAbi, functionName: 'hasRole', args: [liquidator, agentDerived] });
    console.log(`agent ${env.NETTED_AGENT_ADDRESS}: controlled=yes OFFICER=${hasOfficer} LIQUIDATOR=${hasLiquidator}`);

    const client = Client.forTestnet().setOperator(deployer, deployerKey);
    const agents = loadAgents();
    try {
      // 2. Create the missing service accounts (idempotent via data/agents.json).
      for (const { name, role, hbar } of TO_CREATE) {
        if (agents[name]?.accountId) {
          console.log(`${name}: exists ${agents[name].accountId}`);
          continue;
        }
        const priv = PrivateKey.generateECDSA();
        const tx = await new AccountCreateTransaction()
          .setECDSAKeyWithAlias(priv)
          .setInitialBalance(new Hbar(hbar))
          .setMaxAutomaticTokenAssociations(10)
          .freezeWith(client)
          .sign(priv);
        const receipt = await (await tx.execute(client)).getReceipt(client);
        assert.ok(receipt.status === Status.Success && receipt.accountId, `${name} account creation failed`);
        agents[name] = {
          role,
          accountId: receipt.accountId.toString(),
          evm: `0x${priv.publicKey.toEvmAddress()}` as Hex,
          privateKey: `0x${priv.toStringRaw()}` as Hex,
        };
        saveAgents(agents);
        console.log(`${name}: created ${agents[name].accountId} (${agents[name].evm}), ${hbar} HBAR`);
      }

      // 3. Solver keys go in .env (spec 04 section 11.1); arb stays in data/agents.json.
      const b = agents['solver-b'];
      updateRootEnv({ SOLVER_B_ACCOUNT_ID: b.accountId, SOLVER_B_EVM: b.evm, SOLVER_B_KEY: b.privateKey });
      console.log('wrote SOLVER_B_ACCOUNT_ID / SOLVER_B_EVM / SOLVER_B_KEY to .env');

      console.log('\nAccounts bootstrap complete.');
      for (const { name } of TO_CREATE) console.log(`  ${name}  ${agents[name].accountId}  ${agents[name].evm}`);
      console.log('  arb token funding (1000 LUSD + 3000 LCOL) deferred until scenario work.');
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
