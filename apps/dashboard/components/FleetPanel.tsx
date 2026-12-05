'use client';
import { config, etherscan, ensApp, hashscan } from '../lib/config';
import { formatLusd, formatLcol, relativeTime, isoUtc, NA } from '../lib/format';
import type { FleetData } from '../lib/useFleet';
import { usePolling, type Async } from '../lib/usePolling';
import { fetchLineage, type MemberRecords, type LineageEntry } from '../lib/ens';
import { Eyebrow, PanelHead, StatusPill, HexLink, Na, Ext, LoadingState, ErrorState, EmptyState, ReadStatus } from './ui';

function LineageStrip() {
  const read = usePolling<LineageEntry[]>(fetchLineage, 30_000);
  const { data, error, loading, refresh } = read;
  if (error && !data) return <ErrorState error={error} retry={refresh} loading={loading} />;
  const entries = data ?? [];
  if (entries.length === 0) return null;
  return (
    <div className="card p-4 mt-3">
      <ReadStatus read={read} />
      <div className="text-[11px] uppercase tracking-wide text-dim mb-2">Regrow lineage</div>
      <div className="flex flex-col gap-2">
        {entries.map((e) => (
          <div key={e.pruned} className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <Ext href={ensApp(`${e.pruned}.${config.ensParent}`)} className="font-semibold">{e.pruned}</Ext>
            <span className="pill pruned">{e.prunedStatus ?? 'Status unavailable'}</span>
            <span className="text-dim">→ replaced by</span>
            {e.replacement ? (
              <>
                <Ext href={ensApp(`${e.replacement}.${config.ensParent}`)} className="font-semibold">{e.replacement}</Ext>
                <span className="text-dim font-mono text-[11px]">netted.replaces={e.pruned}</span>
                <span className={`pill ${e.replacementJoined ? 'active' : 'none'}`}>
                  {e.replacementJoined === null ? 'Membership unavailable' : e.replacementJoined ? 'Joined on Hedera' : 'Registered name · has not joined Hedera'}
                </span>
                {e.replacementHederaEvm && <HexLink value={e.replacementHederaEvm} />}
              </>
            ) : <span className="text-dim italic">no replacement</span>}
          </div>
        ))}
      </div>
      <p className="mt-2 text-dim text-[11.5px]">
        An agent-decided prune + regrow: the pruned name keeps its records with <span className="font-mono">netted.status=pruned</span> and is listed in <span className="font-mono">netted.pruned</span>; the replacement is added to <span className="font-mono">netted.fleet</span> with a <span className="font-mono">netted.replaces</span> back-pointer. The relay skips pruned labels so it never reverts the status.
      </p>
    </div>
  );
}

function Amt({ value, kind }: { value: string | null; kind: 'lusd' | 'lcol' }) {
  if (value === null || value === '') return <Na />;
  const s = kind === 'lusd' ? formatLusd(value) : formatLcol(value);
  return <span className="font-mono tabular-nums">{s}<span className="text-dim text-[11px] ml-1">{kind === 'lusd' ? 'LUSD' : 'LCOL'}</span></span>;
}

function Row({ m }: { m: MemberRecords }) {
  const resolverLink = m.resolver ? etherscan.address(m.resolver) : undefined;
  return (
    <tr>
      <td>
        <div className="flex items-center gap-2.5">
          <span className="font-semibold tracking-[-0.01em]">
            <Ext href={ensApp(m.name)}>{m.label}</Ext>
          </span>
          <span className="text-dim text-[11px] font-mono">.{config.ensParent}</span>
        </div>
        <div className="text-dim text-[11px] mt-0.5">role · {m.role ?? NA}</div>
      </td>
      <td><StatusPill status={m.status} /></td>
      <td className="text-right"><Amt value={m.creditLimit} kind="lusd" /></td>
      <td className="text-right"><Amt value={m.outstanding} kind="lusd" /></td>
      <td className="text-right"><Amt value={m.deposit} kind="lcol" /></td>
      <td>
        {m.hederaEvm ? (
          <HexLink value={m.hederaEvm} href={m.hederaAccount ? hashscan.account(m.hederaAccount) : undefined} />
        ) : <Na />}
        <div className="text-dim text-[11px] mt-0.5 font-mono">{m.hederaAccount ?? ''}</div>
      </td>
      <td>
        {m.updatedAt ? (
          <span title={isoUtc(m.updatedAt)} className="font-mono text-[12px] text-muted">{relativeTime(m.updatedAt)}</span>
        ) : <Na />}
      </td>
      <td>
        {resolverLink ? <Ext href={resolverLink} className="font-mono text-[11px]">resolver</Ext> : <Na />}
      </td>
    </tr>
  );
}

export function FleetPanel({ fleet }: { fleet: Async<FleetData> }) {
  const members = fleet.data?.members ?? [];
  return (
    <section id="fleet" className="mt-11 scroll-mt-20">
      <Eyebrow>Fleet &amp; credit state</Eyebrow>
      <PanelHead
        title="Agent credit and collateral"
        desc="Agent names and payment addresses resolve on Sepolia. Credit, balances and status are ENS records relayed from Hedera and may lag the contract."
        meta={<Ext href={ensApp(config.ensParent)}>ENS namespace</Ext>}
      />
      <ReadStatus read={fleet} />
      {members.some(member => member.failedReads) && <p className="read-status">Some ENS records could not be read. Unavailable cells are marked below.</p>}
      <div className="card">
        {fleet.loading && !fleet.data && !fleet.error ? (
          <LoadingState label="resolving netted.fleet on Sepolia…" />
        ) : fleet.error && !fleet.data ? (
          <ErrorState error={fleet.error} retry={fleet.refresh} loading={fleet.loading} />
        ) : members.length === 0 ? (
          <EmptyState label="No agents are listed in the ENS fleet record." />
        ) : (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="ENS fleet table">
            <table className="grid">
              <thead>
                <tr>
                  <th>Agent</th><th>Status</th>
                  <th className="text-right">Credit limit</th>
                  <th className="text-right">Outstanding</th>
                  <th className="text-right">Deposit</th>
                  <th>Hedera address</th><th>Updated</th><th>Source</th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => <Row key={m.label} m={m} />)}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {fleet.data && <LineageStrip />}
      <details className="audit-more"><summary>ENS record details</summary>
        <p>Credit limits, balances and timestamps use the Netted text records. The Hedera EVM address is resolved through the ENSIP-11 coin-type record.</p>
      </details>
    </section>
  );
}
