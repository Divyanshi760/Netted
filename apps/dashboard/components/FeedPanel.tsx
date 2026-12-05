'use client';
import { config, hashscan } from '../lib/config';
import { relativeTime, isoUtc, shortHex } from '../lib/format';
import { usePolling } from '../lib/usePolling';
import { fetchContractLogs, decodeLogs, summarize, type NettedEvent, type Labeler } from '../lib/netted';
import { Eyebrow, PanelHead, Ext, LoadingState, ErrorState, EmptyState } from './ui';

async function loadFeed(): Promise<NettedEvent[]> {
  return decodeLogs(await fetchContractLogs(60));
}

const toneClass: Record<string, string> = {
  neutral: '', accent: 'accent', warn: 'warn', danger: 'danger',
};

function FeedRow({ ev, labeler }: { ev: NettedEvent; labeler: Labeler }) {
  const s = summarize(ev, labeler);
  return (
    <div className="grid grid-cols-[78px_1fr_auto] gap-3.5 items-center px-4 py-3 border-b border-edge last:border-b-0 hover:bg-[rgba(37,35,36,0.035)]">
      <span className={`tag ${toneClass[s.tone]}`}>{s.tag}</span>
      <div className="min-w-0">
        <div className="font-medium">{s.title}</div>
        <div className="text-muted text-[12.5px] truncate">{s.detail}</div>
      </div>
      <div className="text-right whitespace-nowrap">
        <Ext href={hashscan.tx(ev.txHash)} className="font-mono text-[11px]">{shortHex(ev.txHash, 6, 4)}</Ext>
        <div className="font-mono text-[11px] text-dim mt-0.5" title={isoUtc(ev.at)}>{relativeTime(ev.at)}</div>
      </div>
    </div>
  );
}

export function FeedPanel({ labeler }: { labeler: Labeler }) {
  const { data, loading, error, updatedAt } = usePolling<NettedEvent[]>(loadFeed, config.pollMs);
  const events = data ?? [];
  return (
    <section id="feed" className="mt-11 scroll-mt-20">
      <Eyebrow>IOUs &amp; clearing</Eyebrow>
      <PanelHead
        title="IOU and settlement activity"
        desc="Review IOU issuance, clearing rounds, settlements, bridge loans, and defaults from the Netted contract. Each entry links to its transaction on HashScan."
        meta={<span>{updatedAt ? `updated ${relativeTime(Math.floor(updatedAt / 1000))}` : 'loading'} · <Ext href={hashscan.contract()}>contract {config.nettedContractId}</Ext></span>}
      />
      <div className="card">
        {loading && events.length === 0 ? (
          <LoadingState label="reading contract logs from the mirror node…" />
        ) : error && events.length === 0 ? (
          <ErrorState error={error} />
        ) : events.length === 0 ? (
          <EmptyState label="No contract events found." />
        ) : (
          <div className="flex flex-col">
            {events.map((ev) => <FeedRow key={ev.key} ev={ev} labeler={labeler} />)}
          </div>
        )}
      </div>
    </section>
  );
}
