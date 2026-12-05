import assert from 'node:assert/strict';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';
import {
  AccountCreateTransaction, AccountId, Client, Hbar, PrivateKey, Status, TokenId, TransferTransaction,
} from '@hashgraph/sdk';
import { erc20Abi, getAddress, keccak256, parseEventLogs, stringToHex, type Hex } from 'viem';
import { makeTestnet, type Member } from './testnet.ts';
import { nettedAbi } from '../packages/shared/abis/Netted.ts';
import { createChainExecution } from '../services/netted-agent/src/exec/chain.ts';
import { createAudit } from '../services/netted-agent/src/audit.ts';
import { buildDecision, buildExecution } from '../services/netted-agent/src/hcs/log.ts';
import type { Action } from '../services/netted-agent/src/exec/adapter.ts';

const DEPOSIT = 8n * 10n ** 8n;      // 8 LCOL
const DUST_LUSD = 20_000n;           // 0.02 LUSD so the member is LUSD-associated for the recovery return
const MEMBER_HBAR = 10;
const IOU_AMOUNT = 500_000n;         // 0.5 LUSD
const CHUNK = 1n * 10n ** 8n;        // sell 1 LCOL
const DUE_SECONDS = 15;
const OFFICER_HBAR_CAP = 20;         // hard cap on officer gas spend
const prepareModelProof = process.argv.includes('--prepare-model-proof');
const recoverIndex = process.argv.indexOf('--recover-model-proof');
const CREDITOR = process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 'member-b';
const MIRROR = 'https://testnet.mirrornode.hedera.com';

const { env, read, publicClient, wallet, contract, asset, agents, issue } = makeTestnet();
const rpc = env.HEDERA_RPC_URL || 'https://testnet.hashio.io/api';
const lcolEvm = getAddress(env.LCOL_EVM!);
const deployer = AccountId.fromString(env.DEPLOYER_ACCOUNT_ID!);
const deployerKey = PrivateKey.fromStringECDSA(env.DEPLOYER_KEY!.replace(/^0x/i, ''));
const lcolToken = TokenId.fromString(env.LCOL_TOKEN_ID!);
const lusdToken = TokenId.fromString(env.LUSD_TOKEN_ID!);
const sdk = Client.forTestnet().setOperator(deployer, deployerKey);

const { address: officerAddr, execution } = createChainExecution(publicClient, contract, env.NETTED_AGENT_KEY!, rpc);
const audit = createAudit(env.NETTED_AGENT_ACCOUNT_ID!, env.NETTED_AGENT_KEY!, env.HCS_TOPIC_ID!);

const dataPath = new URL('../data/agents.json', import.meta.url);
function saveAgent(name: string, rec: Member & { role: string }) {
  const all = JSON.parse(readFileSync(dataPath, 'utf8')) as Record<string, unknown>;
  all[name] = rec;
  const tmp = new URL(`../data/agents.json.${randomUUID()}`, import.meta.url);
  writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, dataPath);
}
const hbar = async (id: string) => ((await (await fetch(`${MIRROR}/api/v1/accounts/${id}`)).json() as { balance?: { balance?: number } }).balance?.balance ?? 0) / 1e8;
const price = () => publicClient.readContract({ ...read, functionName: 'collateralPrice' }) as Promise<bigint>;
const quoteOut = (x: bigint) => publicClient.readContract({ ...read, functionName: 'quoteOut', args: [x] }) as Promise<bigint>;
const now = async () => Number((await publicClient.getBlock()).timestamp);

let officerStart = 0;
async function officerAction(kind: Action['kind'], subject: Hex, action: Action, inputs: object, reason: string, eventName?: 'SwapExecuted') {
  const spent = officerStart - (await hbar(env.NETTED_AGENT_ACCOUNT_ID!));
  assert.ok(spent < OFFICER_HBAR_CAP, `officer gas cap reached (${spent.toFixed(2)} HBAR)`);
  const plan = { kind, subject, inputs, candidates: [{ id: kind, action, reason }] };
  const { id, decision, reasonHash } = buildDecision({ plan, selected: plan.candidates[0], ts: await now(), policy: 'ai', reason, llm: 'none' });
  const decReceipt = await audit(decision);
  console.log(`  HCS decision seq ${decReceipt.sequence} reasonHash ${reasonHash}`);

  const tx = await execution.execute(action, reasonHash) as Hex;        // never retried (chain.ts)
  const receipt = await publicClient.waitForTransactionReceipt({ hash: tx });
  assert.equal(receipt.status, 'success', `${kind} reverted`);
  console.log(`  tx ${tx}`);

  if (eventName) { // reasonHash parity (§17): the on-chain event must carry the decision's hash
    const [event] = parseEventLogs({ abi: nettedAbi, eventName, logs: receipt.logs });
    assert.ok(event && (event.args as { reasonHash: Hex }).reasonHash === reasonHash, `${eventName} reasonHash mismatch`);
    console.log(`  ${eventName}.reasonHash parity OK`);
  }
  const execReceipt = await audit(buildExecution({ decisionId: id, reasonHash, status: 'ok', tx }));
  console.log(`  HCS exec seq ${execReceipt.sequence} (tx linked)`);
  return { tx, receipt, reasonHash };
}

async function main() {
  if (recoverIndex !== -1) {
    const label = process.argv[recoverIndex + 1];
    const fixture = agents[label] as (Member & { role?: string }) | undefined;
    assert.ok(!prepareModelProof && label?.startsWith('live-default-') && fixture?.role === 'live-default-test',
      'Specify one dedicated live-default fixture for recovery');
    const args = [fixture.evm] as const;
    const [member, claims, pot] = await Promise.all([
      publicClient.readContract({ ...read, functionName: 'getMember', args }),
      publicClient.readContract({ ...read, functionName: 'totalClaims', args }),
      publicClient.readContract({ ...read, functionName: 'recoveryPot', args }),
    ]);
    assert.equal(member.status, 3, 'Fixture is not in default');
    assert.ok(claims > 0n && pot >= claims, 'Fixture creditors are not yet fully covered');
    officerStart = await hbar(env.NETTED_AGENT_ACCOUNT_ID!);
    const result = await officerAction('recovery', fixture.evm, { kind: 'recovery', member: fixture.evm },
      { claims, pot }, 'Distribute recovery after the test liquidation funded all creditor claims.');
    const [event] = parseEventLogs({ abi: nettedAbi, eventName: 'RecoveryDistributed', logs: result.receipt.logs });
    assert.ok(event && event.args.toCreditors === claims && event.args.shortfall === 0n, 'Fixture recovery did not cover creditors');
    console.log(`Fixture recovered: paid ${event.args.toCreditors} LUSD base units with zero shortfall`);
    sdk.close();
    return;
  }
  console.log('officer', officerAddr, 'creditor', CREDITOR);
  const creditor = agents[CREDITOR];
  assert.ok(creditor?.privateKey, `creditor ${CREDITOR} missing in agents.json`);
  const cm = await publicClient.readContract({ ...read, functionName: 'getMember', args: [creditor.evm] }) as { status: number };
  assert.ok(cm.status === 1 || cm.status === 2, `creditor ${CREDITOR} not active`);
  if (await hbar(creditor.accountId) < 3) {
    await (await new TransferTransaction().addHbarTransfer(deployer, new Hbar(-3)).addHbarTransfer(AccountId.fromString(creditor.accountId), new Hbar(3)).execute(sdk)).getReceipt(sdk);
    console.log(`topped up ${CREDITOR} with 3 HBAR for issueIOU gas`);
  }

  // 1. Create + fund the dedicated test member.
  const label = `live-default-${Date.now()}`;
  const priv = PrivateKey.generateECDSA();
  const member: Member = { evm: `0x${priv.publicKey.toEvmAddress()}`, accountId: '', privateKey: `0x${priv.toStringRaw()}` };
  const created = await (await (await new AccountCreateTransaction().setECDSAKeyWithAlias(priv).setInitialBalance(new Hbar(MEMBER_HBAR)).setMaxAutomaticTokenAssociations(10).freezeWith(sdk).sign(priv)).execute(sdk)).getReceipt(sdk);
  assert.ok(created.status === Status.Success && created.accountId);
  member.accountId = created.accountId.toString();
  saveAgent(label, { ...member, role: 'live-default-test' });
  console.log(`\n1. member ${label} ${member.accountId} ${member.evm} (${MEMBER_HBAR} HBAR)`);

  await (await new TransferTransaction()
    .addTokenTransfer(lcolToken, deployer, -Number(DEPOSIT)).addTokenTransfer(lcolToken, created.accountId!, Number(DEPOSIT))
    .addTokenTransfer(lusdToken, deployer, -Number(DUST_LUSD)).addTokenTransfer(lusdToken, created.accountId!, Number(DUST_LUSD))
    .execute(sdk)).getReceipt(sdk);
  console.log(`   funded ${DEPOSIT} LCOL + ${DUST_LUSD} LUSD`);

  // 2. approve + join as the member.
  const mw = wallet(member.privateKey);
  await publicClient.waitForTransactionReceipt({ hash: await mw.writeContract({ address: lcolEvm, abi: erc20Abi, functionName: 'approve', args: [contract, DEPOSIT], gas: 1_200_000n }) });
  await publicClient.waitForTransactionReceipt({ hash: await mw.writeContract({ ...read, functionName: 'join', args: [DEPOSIT], gas: 1_800_000n }) });
  const joined = await publicClient.readContract({ ...read, functionName: 'getMember', args: [member.evm] }) as { status: number; creditLimit: bigint };
  assert.equal(joined.status, 1, 'member not Active after join');
  console.log(`2. joined, creditLimit ${joined.creditLimit}`);

  // 3. Borrow a small IOU that will never be repaid.
  const ref = keccak256(stringToHex(`live-default-${label}`));
  const { id: iouId } = await issue({ debtor: member, creditor, amount: IOU_AMOUNT, ref, dueSeconds: DUE_SECONDS });
  const iou = await publicClient.readContract({ ...read, functionName: 'getIOU', args: [iouId] }) as { dueAt: bigint; remaining: bigint };
  console.log(`3. IOU ${iouId} amount ${IOU_AMOUNT} dueAt ${iou.dueAt}`);

  // 4. Wait past dueAt + gracePeriod.
  const grace = await publicClient.readContract({ ...read, functionName: 'gracePeriod' }) as bigint;
  const defaultableAt = Number(iou.dueAt) + Number(grace);
  console.log(`4. waiting until block time > ${defaultableAt} (dueAt + grace)...`);
  while (await now() <= defaultableAt) await new Promise(r => setTimeout(r, 5_000));

  officerStart = await hbar(env.NETTED_AGENT_ACCOUNT_ID!);
  const priceBefore = await price();
  console.log(`\n=== OFFICER PATH === officer HBAR ${officerStart}, pool price ${priceBefore}`);

  // 5. declareDefault (no reasonHash on the event; tx is the HCS link).
  console.log('5. declareDefault');
  const dd = await officerAction('declare_default', member.evm, { kind: 'declare_default', member: member.evm, iouId },
    { iouId: iouId.toString(), dueAt: iou.dueAt.toString(), grace: grace.toString() }, `IOU ${iouId} unpaid past grace.`);
  const [ddEvent] = parseEventLogs({ abi: nettedAbi, eventName: 'DefaultDeclared', logs: dd.receipt.logs });
  console.log(`   DefaultDeclared seized ${(ddEvent.args as { seized: bigint }).seized}`);
  if (prepareModelProof) {
    console.log(`Model proof fixture ready: ${label}`);
    sdk.close();
    return;
  }

  // 6. liquidationSwap: one small chunk, slippage at the 3% guard floor (event carries reasonHash).
  const q = await quoteOut(CHUNK);
  const minOut = q * 9700n / 10000n;
  const deadline = await now() + 120;
  console.log(`6. liquidationSwap ${CHUNK} LCOL, quoteOut ${q}, minOut ${minOut}`);
  await officerAction('liquidation', member.evm, { kind: 'liquidation', member: member.evm, lcolIn: CHUNK, minOut, deadline },
    { lcolIn: CHUNK.toString(), minOut: minOut.toString(), quoteOut: q.toString() }, `Sell ${CHUNK} LCOL for >= ${minOut} LUSD.`, 'SwapExecuted');

  // 7. distributeRecovery (no reasonHash on the event; tx is the HCS link).
  const claims = await publicClient.readContract({ ...read, functionName: 'totalClaims', args: [member.evm] }) as bigint;
  const pot = await publicClient.readContract({ ...read, functionName: 'recoveryPot', args: [member.evm] }) as bigint;
  console.log(`7. distributeRecovery (claims ${claims}, recoveryPot ${pot})`);
  const dr = await officerAction('recovery', member.evm, { kind: 'recovery', member: member.evm },
    { claims: claims.toString(), recoveryPot: pot.toString() }, 'Distribute recovery and return unsold collateral.');
  const [drEvent] = parseEventLogs({ abi: nettedAbi, eventName: 'RecoveryDistributed', logs: dr.receipt.logs });
  const drArgs = drEvent.args as { toCreditors: bigint; toMember: bigint; shortfall: bigint };
  console.log(`   RecoveryDistributed toCreditors ${drArgs.toCreditors} toMember ${drArgs.toMember} shortfall ${drArgs.shortfall}`);

  // 8. writeOff only if a defaulted claim still has a remainder.
  const defaulted = await publicClient.readContract({ ...read, functionName: 'getDefaultedDebtorIOUs', args: [member.evm] }) as bigint[];
  let wroteOff = false;
  for (const id of defaulted) {
    const d = await publicClient.readContract({ ...read, functionName: 'getIOU', args: [id] }) as { state: number; remaining: bigint };
    if (d.state === 4 && d.remaining > 0n) {
      const exited = (await publicClient.readContract({ ...read, functionName: 'getMember', args: [member.evm] }) as { status: number }).status === 4;
      console.log(`8. writeOff IOU ${id} remainder ${d.remaining} (debtor exited: ${exited})`);
      if (exited) { await officerAction('write_off', member.evm, { kind: 'write_off', member: member.evm, iouId: id }, { iouId: id.toString(), remaining: d.remaining.toString() }, `Write off unrecoverable IOU ${id}.`); wroteOff = true; }
    }
  }
  if (!wroteOff) console.log('8. writeOff skipped: recovery covered the claim in full, no remainder (expected without a crash)');

  const priceAfter = await price();
  const officerEnd = await hbar(env.NETTED_AGENT_ACCOUNT_ID!);
  const memberStatus = (await publicClient.readContract({ ...read, functionName: 'getMember', args: [member.evm] }) as { status: number }).status;
  console.log(`\n=== DONE === member status ${memberStatus} (4=Exited)`);
  console.log(`pool price before ${priceBefore} after ${priceAfter}`);
  console.log(`officer HBAR ${officerStart} -> ${officerEnd} (spent ${(officerStart - officerEnd).toFixed(4)}, cap ${OFFICER_HBAR_CAP})`);
  console.log(`HCS topic ${env.HCS_TOPIC_ID}`);
  sdk.close();
}

main().then(() => process.exit(0)).catch((error) => {
  console.error('\nSTOPPED on error:', error instanceof Error ? error.message : error);
  sdk.close();
  process.exit(1);
});
