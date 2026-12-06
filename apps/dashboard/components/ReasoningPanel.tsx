'use client';
import { config, sepoliaExplorer, hashscan, hcsMessage } from '../lib/config';
import { formatUnits } from 'viem';
import { relativeTime, isoUtc, shortHex } from '../lib/format';
import { usePolling } from '../lib/usePolling';
import { fetchTopicMessages, parseMessage, pairDecisions, type DecisionRow } from '../lib/hcs';
import type { Labeler } from '../lib/netted';
import { PanelHead, Ext, LoadingState, ErrorState, EmptyState, ReadStatus, CopyValue } from './ui';

async function loadTrail() {
  return pairDecisions((await fetchTopicMessages()).map(parseMessage));
}

function actionLabel(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const chosen = value as Record<string, unknown>;
  const amount = (key: string, token: 'LUSD' | 'LCOL') => {
    const raw = chosen[key];
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
    return `${formatUnits(BigInt(raw), token === 'LUSD' ? 6 : 8)} ${token}`;
  };
  return amount('limit', 'LUSD') ?? amount('principal', 'LUSD') ?? amount('lcolIn', 'LCOL')
    ?? (typeof chosen.label === 'string' ? chosen.label : null);
}

function ReasonCard({ row, labeler }: { row: DecisionRow; labeler: Labeler }) {
  const d = row.decision.body;
  const exec = row.exec?.body;
  const correction = row.correction?.body;
  const amount = actionLabel(d.chosen);
  const subject = correction?.correctLabel ?? labeler(d.subject);
  const tx = exec?.tx && /^0x[0-9a-f]{64}$/i.test(exec.tx) ? exec.tx : null;
  const txLink = tx && (d.kind === 'regrow' ? sepoliaExplorer.tx(tx) : hashscan.tx(tx));
  const status = exec?.status === 'ok' ? 'Executed' : exec?.status === 'skipped' ? 'Skipped'
    : exec?.status ?? (d.kind === 'quote' ? 'Recommendation' : 'No execution record in this view');

  return (
    <article id={`decision-${row.decision.seq}`} className="card audit-card">
      <div className="audit-card-top">
        <h3>{d.kind.replace(/_/g, ' ')} <span>· {subject}</span></h3>
        <span className="font-mono text-[11px]" title={isoUtc(row.decision.at)}>{relativeTime(row.decision.at)}</span>
      </div>
      <p className="text-muted">{status}{amount ? ` · ${amount}` : ''}{d.llm === 'ok' ? ' · Model selected' : ''}</p>
      {correction && row.correction && (
        <p className="audit-correction">
          <strong>Address corrected on HCS.</strong> Seq {row.decision.seq} recorded {correction.recordedLabel ?? 'a different address'}. Seq {row.correction.seq} identifies {correction.correctLabel ?? shortHex(correction.correctAddress)} as the intended subject. <Ext href={hcsMessage(row.correction.seq)}>Inspect correction</Ext>
        </p>
      )}
      <div className="audit-links">
        <Ext href={hcsMessage(row.decision.seq)}>Inspect decision #{row.decision.seq}</Ext>
        {row.exec && <Ext href={hcsMessage(row.exec.seq)}>Inspect outcome #{row.exec.seq}</Ext>}
        {tx && txLink && <Ext href={txLink}>View transaction {shortHex(tx, 8, 4)}</Ext>}
        {row.exec && <span className={row.hashMatch ? 'text-muted' : 'text-danger'}>{row.hashMatch ? 'Matches HCS outcome hash' : 'HCS outcome hash differs'}</span>}
      </div>
      <details className="audit-details">
        <summary>Rationale, candidates and decision hash</summary>
        <p>{d.reason || 'No reason was recorded.'}</p>
        {d.alternatives?.length ? <p>Other candidates · {d.alternatives.join(', ')}</p> : null}
        <p>Policy · {d.policy === 'ai' ? 'Risk-aware' : d.policy} · {
          d.llm === 'none' ? 'Rules selected the action'
          : d.llm === 'ok' ? 'Model selected from eligible actions'
          : d.llm === 'fallback' ? 'Model consulted, rules selected the action'
          : `Model status · ${d.llm}`
        }</p>
        <p><code title={row.recomputedHash}>{shortHex(row.recomputedHash, 12, 8)}</code> <CopyValue value={row.recomputedHash} label="decision hash" /></p>
        {tx && <p><code title={tx}>{shortHex(tx, 12, 8)}</code> <CopyValue value={tx} label="transaction hash" /></p>}
      </details>
    </article>
  );
}

export function ReasoningPanel({ labeler }: { labeler: Labeler }) {
  const read = usePolling(loadTrail, config.pollMs);
  const { data, loading, error, refresh } = read;
  const rows = data ?? [];
  const priority = rows.find(row => row.decision.seq === 81 && row.decision.body.kind === 'liquidation');
  const corrected = rows.filter(row => row !== priority && row.correction);
  const recent = rows.filter(row => row !== priority && !row.correction);
  return (
    <section id="reasoning">
      <PanelHead
        title="Risk officer decisions and outcomes"
        desc="Hedera Consensus Service (HCS) records what the officer chose and what happened next. The dashboard compares the decision’s hash with the HCS outcome. The transaction shows what ran on-chain."
        meta={<Ext href={hashscan.topic()}>HCS audit topic</Ext>}
      />
      <ReadStatus read={read} />
      {loading && !data && !error ? (
        <div className="card"><LoadingState label="Reading HCS decisions" /></div>
      ) : error && !data ? (
        <div className="card"><ErrorState error={error} retry={refresh} loading={loading} /></div>
      ) : rows.length === 0 ? (
        <div className="card"><EmptyState label="No decisions found on the HCS topic." /></div>
      ) : (
        <div className="grid gap-3.5">
          {priority && <ReasonCard row={priority} labeler={labeler} />}
          {corrected.map(row => <ReasonCard key={row.decision.seq} row={row} labeler={labeler} />)}
          {recent.slice(0, 3).map(row => <ReasonCard key={row.decision.seq} row={row} labeler={labeler} />)}
          {recent.length > 3 && <details className="audit-more"><summary>More HCS decisions ({recent.length - 3})</summary>
            <div className="grid gap-3.5">{recent.slice(3).map(row => <ReasonCard key={row.decision.seq} row={row} labeler={labeler} />)}</div>
          </details>}
        </div>
      )}
    </section>
  );
}
