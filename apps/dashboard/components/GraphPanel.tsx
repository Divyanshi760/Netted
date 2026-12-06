'use client';
import { useMemo } from 'react';
import { ReactFlow, Background, Controls, type Node, type Edge, MarkerType } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { hashscan } from '../lib/config';
import { formatLusd } from '../lib/format';
import type { Async } from '../lib/usePolling';
import type { Labeler } from '../lib/netted';
import type { GraphModel } from '../lib/graph';
import { Eyebrow, PanelHead, Ext, LoadingState, ErrorState, EmptyState, ReadStatus } from './ui';

const ACCENT = '#f1cd70';
const DANGER = '#ec8f81';

/** Deterministic circular layout so the picture is stable across polls. */
function layout(model: GraphModel, label: Labeler): { nodes: Node[]; edges: Edge[] } {
  const ids = [...model.nodes].sort();
  const R = Math.max(150, ids.length * 46);
  const pos = new Map<string, { x: number; y: number }>();
  ids.forEach((addr, i) => {
    const a = (i / ids.length) * Math.PI * 2 - Math.PI / 2;
    pos.set(addr, { x: Math.cos(a) * R, y: Math.sin(a) * R });
  });

  const nodes: Node[] = ids.map((addr) => ({
    id: addr,
    position: pos.get(addr)!,
    data: { label: label(addr) },
    style: {
      background: '#30312b', color: '#f7f5e9', border: '1px solid #726d58',
      borderRadius: 0, padding: '8px 14px', fontSize: 12, fontWeight: 600,
      fontFamily: 'var(--font-jetbrains), monospace',
    },
  }));

  const max = model.edges.reduce((m, e) => (e.amount > m ? e.amount : m), 1n);
  const edges: Edge[] = model.edges.map((e) => {
    const width = 1.5 + Number((e.amount * 1000n) / max) / 1000 * 5;
    const color = e.claim ? DANGER : ACCENT;
    return {
      id: `${e.source}->${e.target}`,
      source: e.source,
      target: e.target,
      label: `${formatLusd(e.amount)} LUSD`,
      labelStyle: { fill: '#f7f5e9', fontSize: 11, fontFamily: 'var(--font-jetbrains), monospace' },
      labelBgStyle: { fill: '#1e1f1c' },
      labelBgPadding: [4, 2] as [number, number],
      style: { stroke: color, strokeWidth: width, strokeDasharray: e.claim ? '6 4' : undefined },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
      animated: false,
    };
  });
  return { nodes, edges };
}

export function GraphPanel({ labeler, read }: { labeler: Labeler; read: Async<GraphModel> }) {
  const { data, loading, error, refresh } = read;
  const model = data ?? { nodes: [], edges: [], totalOpen: 0n };
  const { nodes, edges } = useMemo(() => layout(model, labeler), [model, labeler]);

  return (
    <section id="graph" className="mt-11 scroll-mt-20">
      <Eyebrow>Debt graph</Eyebrow>
      <PanelHead
        title="Outstanding debt by agent"
        desc="Arrows point from the agent that owes money to the agent it must pay. Amounts come from current open IOUs and default claims on Hedera."
        meta={<Ext href={hashscan.contract()}>Hedera contract</Ext>}
      />
      <ReadStatus read={read} />
      <div className="card graph-frame">
        {loading && !data && !error ? (
          <LoadingState label="Reading outstanding IOUs from Hedera" />
        ) : error && !data ? (
          <ErrorState error={error} retry={refresh} loading={loading} />
        ) : model.nodes.length === 0 ? (
          <EmptyState label="There are no outstanding IOUs or claims." />
        ) : (
          <div className="live-graph-canvas">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              colorMode="dark"
              fitView
              fitViewOptions={{ padding: 0.25 }}
              nodesDraggable={false}
              nodesConnectable={false}
              zoomOnScroll={false}
              preventScrolling={false}
              elementsSelectable={false}
              proOptions={{ hideAttribution: false }}
            >
              <Background bgColor="#1e1f1c" color="#66624f" gap={28} />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
        )}
      </div>
      {nodes.length > 0 && <details className="graph-obligations">
        <summary>View debts and claims as a table</summary>
        <table className="grid">
          <thead><tr><th scope="col">Debtor</th><th scope="col">Creditor</th><th scope="col">Balance</th><th scope="col">Type</th></tr></thead>
          <tbody>{model.edges.map(edge => <tr key={`${edge.source}:${edge.target}`}>
            <td>{labeler(edge.source)}</td><td>{labeler(edge.target)}</td><td>{formatLusd(edge.amount)} LUSD</td>
            <td>{edge.claim ? 'Default claim' : 'Open IOU'}</td>
          </tr>)}</tbody>
        </table>
      </details>}
      <p className="mt-2.5 text-dim text-[11.5px]">Amber shows open IOUs. Dashed red shows unpaid claims against defaulted members.</p>
    </section>
  );
}
