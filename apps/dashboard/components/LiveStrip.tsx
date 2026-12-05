'use client';
import { useChainStats } from '../lib/stats';
import { config, hashscan, ensApp } from '../lib/config';
import { formatLusd, relativeTime, NA } from '../lib/format';
import { Ext } from './ui';

/**
 * The live status strip, shown on both `/` and `/live`. Every figure is derived live from the
 * Hedera Mirror Node contract logs (see lib/stats.ts). While the first read is
 * in flight, or if it fails, figures read "…"/"not available" rather than showing a placeholder number.
 */
export function LiveStrip() {
  const { data, loading, updatedAt } = useChainStats();

  const num = (v: number | undefined) =>
    v === undefined ? (loading ? '…' : NA) : v.toLocaleString('en-US');
  const lusd = (v: bigint | undefined) =>
    v === undefined ? (loading ? '…' : NA) : formatLusd(v);

  const items: { label: string; value: string }[] = [
    { label: 'Debt cleared in loops', value: data ? `${lusd(data.debtClearedLusd)} LUSD` : (loading ? '…' : NA) },
    { label: 'Clearing rounds', value: num(data?.clearingRounds) },
    { label: 'IOUs issued', value: num(data?.iousIssued) },
    { label: 'Officer actions', value: num(data?.officerActions) },
    { label: 'Members', value: num(data?.members) },
  ];

  const last = data?.lastEventAt ? relativeTime(data.lastEventAt) : loading ? '…' : NA;

  return (
    <div className="card">
      <div className="flex items-center gap-2.5 px-4 py-2.5 border-b border-edge">
        <span className="w-[7px] h-[7px] rounded-full bg-accent shadow-[0_0_0_3px_var(--color-accent-soft)]" />
        <span className="font-mono text-[11px] tracking-[0.14em] uppercase text-dim">Live · Hedera testnet + Sepolia</span>
        <span className="flex-1" />
        <span className="font-mono text-[11px] text-dim">
          last event {last}
          {updatedAt ? ` · refreshed ${relativeTime(Math.floor(updatedAt / 1000))}` : ''}
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-x divide-edge">
        {items.map((it) => (
          <div key={it.label} className="px-4 py-3.5 border-b border-edge lg:border-b-0">
            <div className="font-mono text-[20px] tracking-[-0.01em] text-fg tabular-nums">{it.value}</div>
            <div className="mt-0.5 text-[11.5px] text-dim">{it.label}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-[11px] text-dim border-t border-edge">
        <span>Sources:</span>
        <Ext href={config.hederaMirrorUrl} className="font-mono text-[11px]">mirror node</Ext>
        <span>·</span>
        <Ext href={hashscan.contract()} className="font-mono text-[11px]">contract {config.nettedContractId}</Ext>
        <span>·</span>
        <Ext href={hashscan.topic()} className="font-mono text-[11px]">HCS {config.hcsTopicId}</Ext>
        <span>·</span>
        <Ext href={ensApp(config.ensParent)} className="font-mono text-[11px]">{config.ensParent}</Ext>
      </div>
    </div>
  );
}
