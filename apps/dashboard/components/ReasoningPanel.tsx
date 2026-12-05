'use client';
import { config, hashscan } from '../lib/config';
import { relativeTime, isoUtc, shortHex } from '../lib/format';
import { usePolling } from '../lib/usePolling';
import { fetchTopicMessages, parseMessage, pairDecisions, type DecisionRow } from '../lib/hcs';
import { Eyebrow, PanelHead, Ext, LoadingState, ErrorState, EmptyState } from './ui';

async function loadTrail(): Promise<DecisionRow[]> {
  const messages = await fetchTopicMessages(60);
  return pairDecisions(messages.map(parseMessage));
}

function toneForKind(kind: string): string {
  if (kind.includes('default') || kind === 'liquidation') return 'danger';
  if (kind === 'bridge_loan' || kind.includes('fleet')) return 'warn';
  return 'accent';
}

function ReasonCard({ row }: { row: DecisionRow }) {
  const d = row.decision.body;
  const exec = row.exec?.body;
  const chosen = d.chosen as { action?: string; amount?: string; id?: string };
  return (
    <article className="card p-4">
      <div className="flex items-center gap-2.5 flex-wrap mb-2">
        <span className={`tag ${toneForKind(d.kind)}`}>{d.kind.replace(/_/g, ' ')}</span>
        <span className="font-semibold tracking-[-0.01em]">{d.subject.replace(`.${config.ensParent}`, '')}</span>
        <span className="text-dim">→</span>
        <span className="font-mono text-[12px] text-muted">{chosen.action ?? chosen.id ?? 'Action unavailable'}{chosen.amount ? ` · ${chosen.amount}` : ''}</span>
        <span className="tag">{d.policy}</span>
        <span className="tag">llm: {d.llm}{d.model ? ` (${d.model})` : ''}</span>
        <span className="ml-auto font-mono text-[11px] text-dim" title={isoUtc(row.decision.at)}>{relativeTime(row.decision.at)}</span>
      </div>

      <p className="text-muted text-[13px]">{d.reason || <span className="italic text-dim">no reason recorded</span>}</p>

      {d.alternatives && d.alternatives.length > 0 && (
        <p className="text-dim text-[11.5px] mt-1.5">alternatives considered: <span className="font-mono">{d.alternatives.join(', ')}</span></p>
      )}

      <div className="flex items-center gap-x-5 gap-y-2 flex-wrap mt-3 pt-3 border-t border-edge text-[12px]">
        <span className="font-mono text-[11px] flex items-center gap-2">
          {row.hashMatch ? (
            <><span className="text-accent font-bold">hash matches ✓</span><span className="text-dim">keccak256(decision) = exec.reasonHash</span></>
          ) : row.exec ? (
            <span className="text-danger font-bold">hash mismatch ✗</span>
          ) : (
            <span className="text-dim">awaiting exec…</span>
          )}
        </span>
        <span className="font-mono text-[11px] text-dim">{shortHex(row.recomputedHash, 10, 6)}</span>
        <span className="ml-auto flex items-center gap-3">
          {exec && <span className={`tag ${exec.status === 'ok' ? 'accent' : exec.status === 'reverted' ? 'danger' : ''}`}>{exec.status}</span>}
          <Ext href={hashscan.topicMessage(row.decision.seq)} className="font-mono text-[11px]">decision #{row.decision.seq}</Ext>
          {row.exec && <Ext href={hashscan.topicMessage(row.exec.seq)} className="font-mono text-[11px]">exec #{row.exec.seq}</Ext>}
          {exec?.tx && exec.tx.startsWith('0x') && <Ext href={hashscan.tx(exec.tx)} className="font-mono text-[11px]">tx</Ext>}
        </span>
      </div>
    </article>
  );
}

export function ReasoningPanel() {
  const { data, loading, error, updatedAt } = usePolling<DecisionRow[]>(loadTrail, config.pollMs);
  const rows = data ?? [];
  const verified = rows.filter((r) => r.hashMatch).length;

  return (
    <section id="reasoning" className="mt-11 scroll-mt-20">
      <Eyebrow>Agent reasoning &amp; audit trail</Eyebrow>
      <PanelHead
        title="Officer decisions and execution"
        desc="Review what the officer decided and what executed. The dashboard hashes the original decision message and checks it against the hash in the execution record."
        meta={<span>{updatedAt ? `${verified}/${rows.length} verified · updated ${relativeTime(Math.floor(updatedAt / 1000))}` : 'loading'} · <Ext href={hashscan.topic()}>topic {config.hcsTopicId}</Ext></span>}
      />
      {loading && rows.length === 0 ? (
        <div className="card"><LoadingState label={`reading topic ${config.hcsTopicId} from the mirror node…`} /></div>
      ) : error && rows.length === 0 ? (
        <div className="card"><ErrorState error={error} /></div>
      ) : rows.length === 0 ? (
        <div className="card"><EmptyState label="No decisions found on the HCS topic." /></div>
      ) : (
        <div className="grid gap-3.5">
          {rows.map((r) => <ReasonCard key={r.decision.seq} row={r} />)}
        </div>
      )}
    </section>
  );
}
