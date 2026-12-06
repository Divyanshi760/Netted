'use client';

import { useChainStats } from '../lib/stats';
import { config, hashscan } from '../lib/config';
import { formatLusd, NA } from '../lib/format';
import type { GraphModel } from '../lib/graph';
import type { Async } from '../lib/usePolling';
import { Ext, ErrorState, ReadStatus } from './ui';

export function LiveStrip({ graph }: { graph: Async<GraphModel> }) {
  const history = useChainStats();
  const h = history.data;
  const items = [
    { label: 'Open debt and claims', value: graph.data && `${formatLusd(graph.data.totalOpen)} LUSD`, loading: graph.loading },
    { label: 'Debt cleared in loops', value: h && `${formatLusd(h.debtClearedLusd)} LUSD`, loading: history.loading },
    { label: 'Cash paid on IOUs', value: h && `${formatLusd(h.cashSettledLusd)} LUSD`, loading: history.loading },
    { label: 'Finalized rounds', value: h && h.clearingRounds.toLocaleString('en-US'), loading: history.loading },
    { label: 'Contract members', value: h && h.members.toLocaleString('en-US'), loading: history.loading },
  ];

  return (
    <div className="card">
      <div className="summary-source">
        <span>Hedera testnet · current debt and totals from contract logs</span>
        <Ext href={hashscan.contract()}>Contract {config.nettedContractId}</Ext>
      </div>
      <dl className="summary-metrics">
        {items.map(({ label, value, loading }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value ?? (loading ? <span className="metric-skeleton" aria-label="Loading" /> : NA)}</dd>
          </div>
        ))}
      </dl>
      <div className="summary-source summary-updates">
        <div><span>Obligations · Hedera RPC</span><ReadStatus read={graph} />{graph.error && !graph.data && <ErrorState error={graph.error} retry={graph.refresh} loading={graph.loading} />}</div>
        <div><span>Historical totals · Mirror Node</span><ReadStatus read={history} />{history.error && !h && <ErrorState error={history.error} retry={history.refresh} loading={history.loading} />}</div>
      </div>
    </div>
  );
}
