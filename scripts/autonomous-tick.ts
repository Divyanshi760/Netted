/**
 * Autonomous-path validation: run ONE officer tick with LLM_MODE=always, restricted to a small
 * member set. Dry-run stubs audit+execution (LLM runs, nothing hits chain); --execute uses the
 * real officer + HCS audit for a single supervised live tick.
 *
 *   node --import tsx scripts/autonomous-tick.ts            # dry-run (no chain writes)
 *   node --import tsx scripts/autonomous-tick.ts --execute  # one supervised live tick
 *   node --import tsx scripts/autonomous-tick.ts --model-proof --only <fixture-label> [--execute]
 *
 * Reports: per-decision `llm` field (ok/fallback/none), model latency per call, and schema failures
 * (llm=fallback despite a 2xx LLM response => choice.parse rejected the model output).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPublicClient, decodeEventLog, formatUnits, http, type Address } from 'viem';
import { hederaTestnet } from 'viem/chains';
import { loadConfig, withRpcRetry } from '../packages/shared/src/index.ts';
import { nettedAbi } from '../packages/shared/abis/Netted.ts';
import { contractReader, createIndexer, mirrorLogs } from '../services/netted-agent/src/indexer.ts';
import { createSnapshotReader } from '../services/netted-agent/src/state/snapshot.ts';
import { createPoolReader } from '../services/netted-agent/src/features/market.ts';
import { createTick, runTick } from '../services/netted-agent/src/policy.ts';
import { createChainExecution } from '../services/netted-agent/src/exec/chain.ts';
import { createAudit } from '../services/netted-agent/src/audit.ts';
import { readRootEnv } from './env.js';

const execute = process.argv.includes('--execute');
const modelProof = process.argv.includes('--model-proof');
const onlyIdx = process.argv.indexOf('--only');
const onlyArg = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : undefined;
if (modelProof && !onlyArg?.startsWith('live-default-')) {
  throw new Error('--model-proof requires --only with a dedicated live-default fixture label');
}
const env = readRootEnv();
const config = { ...loadConfig(env), LLM_MODE: 'always' as const };
const contract = config.NETTED_CONTRACT as Address;
const asset = config.LUSD_EVM as Address;
const client = withRpcRetry(createPublicClient({ chain: hederaTestnet, transport: http(config.HEDERA_RPC_URL, { timeout: 8_000 }) }));

const agents = JSON.parse(readFileSync(new URL('../data/agents.json', import.meta.url), 'utf8')) as Record<string, { evm: Address; role?: string }>;
if (modelProof && agents[onlyArg!]?.role !== 'live-default-test') throw new Error('Unknown live-default test fixture');
if (modelProof && (config.LLM_PROVIDER !== 'gemini' || !config.LLM_API_KEY)) throw new Error('Configure Gemini for the model proof');
const RESTRICT = ['editor-2', 'translate', 'scout'];
const allow = new Set(RESTRICT.map((r) => agents[r]?.evm?.toLowerCase()).filter(Boolean));

// Instrument fetch to time LLM calls and separate transport vs schema failures.
const llmCalls: { ms: number; ok: boolean; status: number }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any) => {
  const url = String(typeof input === 'object' && input?.url ? input.url : input);
  if (url.includes('chat/completions') || url.includes('generativelanguage')) {
    const t = Date.now();
    try { const r = await realFetch(input, init); llmCalls.push({ ms: Date.now() - t, ok: r.ok, status: r.status }); return r; }
    catch (e) { llmCalls.push({ ms: Date.now() - t, ok: false, status: 0 }); throw e; }
  }
  return realFetch(input, init);
}) as typeof fetch;

const decisions: { kind: string; subject: string; llm: string; model?: string }[] = [];
const proofOutcomes: string[] = [];
const publish = (type: string, value: any) => { if (type === 'decision.made') decisions.push({ kind: value.kind, subject: value.subject, llm: value.llm, model: value.model }); };

const dryReceipt = { topic: 'dry', sequence: '0', transaction: 'dry' };
const stubAudit = Object.assign(async () => dryReceipt, { submit: async () => async () => dryReceipt });
const stubExec = { execute: async () => '0xDRYRUN_no_chain_write' };

async function main() {
  console.log(`autonomous tick — ${execute ? 'LIVE (supervised)' : 'DRY-RUN (exec disabled)'} · LLM_MODE=always · provider=${config.LLM_PROVIDER}`);
  if (!onlyArg && execute) console.log(`restricted to: ${RESTRICT.join(', ')}`);

  const pool = config.LCOL_LUSD_PAIR && config.LCOL_EVM ? createPoolReader(client, config.LCOL_LUSD_PAIR as Address, config.LCOL_EVM as Address) : undefined;
  const indexer = createIndexer({ readLogs: mirrorLogs(config.HEDERA_MIRROR_URL, contract), readProjection: contractReader(client, contract), emit: () => {} });
  await indexer.poll();
  if (!indexer.state) throw new Error('indexer produced no state');
  const readSnapshot = createSnapshotReader(client, contract, asset, config.CASH_RESERVE_LUSD, pool);
  const full = await readSnapshot(indexer.state);

  // --only <addr|label> allowlists exactly one member (used for the single supervised action).
  const onlyAddr = onlyArg ? (onlyArg.startsWith('0x') ? onlyArg : agents[onlyArg]?.evm)?.toLowerCase() : undefined;
  if (onlyArg && !onlyAddr) throw new Error(`--only ${onlyArg}: no such member`);
  // Dry run exercises the LLM across the full fleet; the live tick is restricted to the chosen set.
  const present = onlyAddr
    ? full.members.filter((m) => m.address.toLowerCase() === onlyAddr)
    : execute ? full.members.filter((m) => allow.has(m.address.toLowerCase())) : full.members;
  if (modelProof) {
    assert.equal(present.length, 1, 'Fixture has not reached the indexed ledger');
    assert.equal(present[0].status, 3, 'Fixture must be in default');
    assert.equal(present[0].lastSwap, 0, 'Fixture already ran a liquidation');
    assert.ok(full.reserves, 'Liquidation proof requires live pool reserves');
  }
  if (onlyAddr) console.log(`allowlisted to a single member: ${onlyArg} (${onlyAddr})`);
  if (execute && !onlyAddr) {
    const labels = present.map((m) => RESTRICT.find((r) => agents[r]?.evm?.toLowerCase() === m.address.toLowerCase()));
    const missing = RESTRICT.filter((r) => !present.some((m) => m.address.toLowerCase() === agents[r]?.evm?.toLowerCase()));
    console.log(`officer restricted to: ${labels.join(', ') || '(none)'}`);
    if (missing.length) console.log(`not on-chain (officer cannot act): ${missing.join(', ')}`);
  } else {
    console.log(`officer snapshot: ${present.length} members`);
  }
  const snapshot = { ...full, members: present };

  const officer = execute ? createChainExecution(client, contract, config.NETTED_AGENT_KEY!, config.HEDERA_RPC_URL) : undefined;
  const audit = execute ? createAudit(config.NETTED_AGENT_ACCOUNT_ID!, config.NETTED_AGENT_KEY!, config.HCS_TOPIC_ID!) : stubAudit;
  const tick = createTick(config, {
    audit, execution: officer?.execution ?? stubExec, publish, simulated: !execute,
    ...(modelProof ? { modelProof: {
      subject: agents[onlyArg!].evm,
      observe({ candidates, selected, reason, llm, model }) {
        proofOutcomes.push(llm);
        console.log('model comparison', JSON.stringify({
          candidates: candidates.map(({ id, action, reason }) => ({
            id, reason, ...(action?.kind === 'liquidation' && {
              lcolIn: formatUnits(action.lcolIn, 8), minLusdOut: formatUnits(action.minOut, 6),
            }),
          })),
          deterministic: candidates[0].id, selected: selected.id, reason, llm, model,
        }));
      },
    } } : {}),
  });

  const started = Date.now();
  const ran = await runTick(snapshot, tick);
  const elapsed = Date.now() - started;

  console.log(`\ntick ran: ${ran} · wall ${elapsed}ms · decisions: ${decisions.length}`);
  for (const d of decisions) console.log(`   decision kind=${d.kind} subject=${d.subject.slice(0, 10)} llm=${d.llm}${d.model ? ` model=${d.model}` : ''}`);

  const outcomes = modelProof ? proofOutcomes : decisions.map(({ llm }) => llm);
  const okFields = outcomes.filter((llm) => llm === 'ok').length;
  const fallbackFields = outcomes.filter((llm) => llm === 'fallback').length;
  const noneFields = outcomes.filter((llm) => llm === 'none').length;
  const transportFails = llmCalls.filter((c) => !c.ok).length;
  // schema failure = the model answered 2xx but the decision still fell back (choice.parse rejected it)
  const schemaFails = Math.max(0, fallbackFields - transportFails);
  const lat = llmCalls.map((c) => c.ms);
  console.log(`\nLLM calls: ${llmCalls.length}  latencies(ms): [${lat.join(', ')}]${lat.length ? `  min ${Math.min(...lat)} / max ${Math.max(...lat)} / avg ${Math.round(lat.reduce((a, b) => a + b, 0) / lat.length)}` : ''}`);
  console.log(`llm field tally: ok=${okFields} fallback=${fallbackFields} none=${noneFields}`);
  console.log(`transport failures: ${transportFails} · schema failures (2xx but choice.parse rejected): ${schemaFails}`);
  console.log(`tokens: in=${tick.llmStats.inputTokens} out=${tick.llmStats.outputTokens} calls=${tick.llmStats.calls}`);

  // Single supervised action: report the HCS pair, tx, llm field, and reasonHash parity on-chain.
  if (execute && onlyAddr) {
    const rec = (tick.history as any[])[0];
    console.log('\n--- supervised action ---');
    if (rec?.exec?.tx) {
      console.log(`HCS decision seq ${rec.hcs?.sequence} · exec seq ${rec.exec?.hcs?.sequence}`);
      console.log(`tx ${rec.exec.tx} · status ${rec.exec.status} · llm ${rec.llm}`);
      console.log(`reasonHash (decision) ${rec.reasonHash}`);
      const receipt = await client.getTransactionReceipt({ hash: rec.exec.tx as `0x${string}` });
      const ev = receipt.logs.filter(log => log.address.toLowerCase() === contract.toLowerCase())
        .map((l) => { try { return decodeEventLog({ abi: nettedAbi, data: l.data, topics: l.topics }); } catch { return null; } })
        .find((d) => d && (d.args as any)?.reasonHash);
      const eventReason = (ev?.args as any)?.reasonHash;
      console.log(`reasonHash (event)    ${eventReason ?? '(no reasonHash event found)'}`);
      console.log(`reasonHash parity: ${eventReason === rec.reasonHash}`);
      if (ev?.eventName === 'CreditLimitSet') console.log(`CreditLimitSet old=${formatUnits((ev.args as any).oldLimit, 6)} new=${formatUnits((ev.args as any).newLimit, 6)} LUSD`);
      if (modelProof) {
        assert.equal(receipt.status, 'success');
        assert.equal(ev?.eventName, 'SwapExecuted');
        assert.ok(ev && ev.eventName === 'SwapExecuted');
        assert.equal(ev.args.member.toLowerCase(), onlyAddr);
        assert.equal(ev.args.lcolIn, BigInt(rec.chosen.lcolIn));
        assert.equal(ev.args.reasonHash, rec.reasonHash);
        assert.ok(rec.hcs?.sequence && rec.exec.hcs?.sequence, 'Missing an HCS consensus receipt');
        assert.equal(rec.exec.decisionId, rec.id);
        const topic = config.HCS_TOPIC_ID;
        console.log(`decision https://hashscan.io/testnet/topic/${topic}/message/${rec.hcs.sequence}`);
        console.log(`execution https://hashscan.io/testnet/topic/${topic}/message/${rec.exec.hcs.sequence}`);
        console.log(`swap https://hashscan.io/testnet/transaction/${rec.exec.tx}`);
      }
    } else {
      console.log(`no on-chain action executed (status ${rec?.exec?.status ?? 'no-decision'})`);
    }
  }

  if (modelProof) {
    const record = tick.history[0] as { exec?: { status?: string }; reason?: string } | undefined;
    if (record?.reason) console.log(`model reason: ${record.reason}`);
    if (record?.exec?.status !== 'ok') {
      console.log('Model influence proof incomplete. No successful alternate liquidation was recorded.');
      process.exitCode = 2;
    } else if (!execute) {
      console.log('Dry run found an alternate. Live mode will evaluate the current snapshot and apply the same gate.');
    }
    return;
  }
  const clean = ran !== false && transportFails === 0 && schemaFails === 0;
  console.log(`\nVERDICT: ${clean ? 'CLEAN' : 'NOT CLEAN'} (${execute ? 'live tick' : 'dry-run'})`);
  if (!execute) console.log(clean ? 'Dry-run clean → safe to run the supervised live tick (--execute).' : 'Dry-run not clean → NOT proceeding to live.');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error('\nSTOPPED:', e instanceof Error ? e.message : e); process.exit(1); });
