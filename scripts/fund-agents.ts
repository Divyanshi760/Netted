// Top each fleet member (and the market) up to a target HBAR balance from the deployer, so they have
// gas headroom for issueIOU/settle during testnet scenarios. Only the deficit is transferred.
// Usage: node --import tsx scripts/fund-agents.ts [targetHbar]   (default 50)
import { Client, Hbar, PrivateKey, TransferTransaction, AccountId } from '@hashgraph/sdk';
import { makeTestnet } from './testnet.js';

const target = Number(process.argv[2] ?? 50);
if (!Number.isFinite(target) || target <= 0) throw new Error('Target HBAR must be a positive number');
const t = makeTestnet();
const mirror = t.env.HEDERA_MIRROR_URL || 'https://testnet.mirrornode.hedera.com';
// data/agents.json keys: writer..render are member-a..d; the rest keep their role labels.
const members = ['member-a', 'member-b', 'member-c', 'member-d', 'scout', 'quant', 'translate', 'editor', 'market'];
const targetTb = BigInt(Math.round(target * 1e8));

async function tinybars(accountId: string) {
  const response = await fetch(`${mirror}/api/v1/accounts/${accountId}`, { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error(`Mirror query for ${accountId} returned HTTP ${response.status}`);
  const body = await response.json() as { balance?: { balance?: number } };
  return BigInt(body.balance?.balance ?? 0);
}

const tx = new TransferTransaction();
let totalTb = 0n;
for (const label of members) {
  const agent = t.agents[label];
  if (!agent) { console.log(`${label}: missing from agents file, skipping`); continue; }
  const balance = await tinybars(agent.accountId);
  const need = targetTb > balance ? targetTb - balance : 0n;
  console.log(`${label.padEnd(10)} ${agent.accountId.padEnd(14)} ${(Number(balance) / 1e8).toFixed(2)} HBAR` + (need > 0n ? ` -> +${(Number(need) / 1e8).toFixed(2)}` : ' (ok)'));
  if (need > 0n) { tx.addHbarTransfer(AccountId.fromString(agent.accountId), Hbar.fromTinybars(Number(need))); totalTb += need; }
}

if (totalTb === 0n) { console.log('\nAll members already at or above target.'); process.exit(0); }
if (!t.env.DEPLOYER_ACCOUNT_ID || !t.env.DEPLOYER_KEY) throw new Error('DEPLOYER_ACCOUNT_ID and DEPLOYER_KEY are required');
tx.addHbarTransfer(AccountId.fromString(t.env.DEPLOYER_ACCOUNT_ID), Hbar.fromTinybars(-Number(totalTb)));
const operator = Client.forTestnet().setOperator(t.env.DEPLOYER_ACCOUNT_ID, PrivateKey.fromStringECDSA(t.env.DEPLOYER_KEY.replace(/^0x/i, '')));
try {
  const receipt = await (await tx.execute(operator)).getReceipt(operator);
  console.log(`\nFunded ${(Number(totalTb) / 1e8).toFixed(2)} HBAR total from deployer: ${receipt.status.toString()}`);
} finally {
  operator.close();
}
