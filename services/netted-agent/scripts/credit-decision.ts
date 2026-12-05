/**
 * Drives one real officer credit-limit decision for a chosen member, through the same pipeline the
 * tick uses: buildDecision → HCS decision → on-chain setCreditLimit(reasonHash) → HCS exec. Used to
 * produce a controlled, video-safe credit change for the live ENS-relay proof.
 *
 *   node --import @netted/shared/service-env --import tsx services/netted-agent/scripts/credit-decision.ts [label]
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, http, formatUnits, decodeEventLog, type Address } from 'viem';
import { loadConfig } from '@netted/shared';
import { nettedAbi } from '@netted/shared/abis/Netted';
import { createChainExecution } from '../src/exec/chain.js';
import { createAudit } from '../src/audit.js';
import { buildDecision, buildExecution } from '../src/hcs/log.js';

const label = process.argv[2] ?? 'editor';
if (label === 'writer' || label === 'analyst') throw new Error(`refusing to touch video-critical member ${label}`);

const config = loadConfig();
const key = config.NETTED_AGENT_KEY;
const topicAccount = config.NETTED_AGENT_ACCOUNT_ID;
const topic = config.HCS_TOPIC_ID;
const contract = config.NETTED_CONTRACT as Address;
if (!key || !topicAccount || !topic || !contract) throw new Error('need NETTED_AGENT_KEY, NETTED_AGENT_ACCOUNT_ID, HCS_TOPIC_ID, NETTED_CONTRACT');

const agents = JSON.parse(readFileSync(new URL('../../../data/agents.json', import.meta.url), 'utf8')) as Record<string, { evm: string }>;
const member = agents[label]?.evm as Address;
if (!member) throw new Error(`no agent '${label}' in data/agents.json`);

const client = createPublicClient({ transport: http(config.HEDERA_RPC_URL) });
const { address: officer, execution } = createChainExecution(client, contract, key, config.HEDERA_RPC_URL);
const audit = createAudit(topicAccount, key, topic);

const m = await client.readContract({ address: contract, abi: nettedAbi, functionName: 'getMember', args: [member] }) as { creditLimit: bigint; deposit: bigint };
const p = await client.readContract({ address: contract, abi: nettedAbi, functionName: 'params', args: [] }) as readonly unknown[];
const minStepUp = p[4] as bigint; // Params tuple: [baseLtvBps, maxLtvBps, maintenanceLtvBps, maxStepUpBps, minStepUp, ...]
const current = m.creditLimit;
const target = current + minStepUp; // a raise by the step floor — within the step-up cap by construction

console.log(`member ${label} ${member}`);
console.log(`officer ${officer}`);
console.log(`creditLimit ${formatUnits(current, 6)} LUSD → ${formatUnits(target, 6)} LUSD (minStepUp ${formatUnits(minStepUp, 6)})`);

const action = { kind: 'credit_limit', member, limit: target } as const;
const selected = { id: `credit-${label}`, action, reason: `Raise ${label} credit by the minimum step.` };
const plan = { kind: 'credit_limit', subject: member, inputs: { current: current.toString(), target: target.toString() }, candidates: [selected], close: false };
const { id, decision, reasonHash } = buildDecision({ plan, selected, ts: Math.floor(Date.now() / 1000), policy: 'ai', reason: selected.reason, llm: 'none' });
console.log(`decisionId ${id}`);
console.log(`reasonHash ${reasonHash}`);

const started = Date.now();
const decisionReceipt = await (await audit.submit(decision))();
console.log(`HCS decision  seq=${decisionReceipt.sequence} tx=${decisionReceipt.transaction}`);

let tx: string | undefined;
let status = 'ok';
let error: string | undefined;
try {
  tx = await execution.execute(action, reasonHash); // simulates first; throws (and we stop) on revert
} catch (cause) {
  status = 'reverted';
  error = cause instanceof Error ? cause.message : 'execution failed';
}

const execReceipt = await (await audit.submit(buildExecution({ decisionId: id, reasonHash, status, tx, error })))();
console.log(`HCS exec      seq=${execReceipt.sequence} status=${status}`);
if (status !== 'ok' || !tx) throw new Error(`execution ${status}: ${error ?? 'no tx'}`);

const receipt = await client.getTransactionReceipt({ hash: tx as `0x${string}` });
const block = await client.getBlock({ blockNumber: receipt.blockNumber });
const event = receipt.logs
  .map((l) => { try { return decodeEventLog({ abi: nettedAbi, data: l.data, topics: l.topics }); } catch { return null; } })
  .find((d) => d?.eventName === 'CreditLimitSet') as { args: { oldLimit: bigint; newLimit: bigint; reasonHash: string } } | undefined;

console.log('---');
console.log(`hedera tx     ${tx}`);
console.log(`hedera block  ${receipt.blockNumber} ts=${block.timestamp} (${new Date(Number(block.timestamp) * 1000).toISOString()})`);
console.log(`event         oldLimit=${event && formatUnits(event.args.oldLimit, 6)} newLimit=${event && formatUnits(event.args.newLimit, 6)}`);
console.log(`reasonHash parity (event vs decision): ${event?.args.reasonHash === reasonHash}`);
console.log(`elapsed       ${(Date.now() - started) / 1000}s`);
