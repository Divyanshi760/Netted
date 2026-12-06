'use client';
import { ReactFlow, Background, type Node, type Edge, MarkerType, BackgroundVariant, useNodesState } from '@xyflow/react';
import '@xyflow/react/dist/style.css';

const DARK = {
  background: '#232220',
  color: '#f3f0e8',
  border: '1px solid rgba(243,240,232,0.18)',
  borderRadius: 0,
  padding: '10px 14px',
  minWidth: 136,
  fontSize: 12,
  fontFamily: 'var(--font-inter), Inter, sans-serif',
  textAlign: 'left' as const,
};
const SUN = { ...DARK, background: '#f3e085', color: '#1b1a17', border: '1px solid #1b1a17' };

function label(title: string, sub: string, onDark = true) {
  return (
    <div>
      <div style={{ fontWeight: 600 }}>{title}</div>
      <div
        style={{
          fontFamily: 'var(--font-jetbrains), monospace',
          fontSize: 10,
          marginTop: 2,
          color: onDark ? '#9b958b' : 'rgba(27,26,23,0.65)',
        }}
      >
        {sub}
      </div>
    </div>
  );
}

const initialNodes: Node[] = [
  { id: 'buyer', position: { x: 0, y: 30 }, data: { label: label('Buyer', 'signs IOU') }, style: DARK },
  { id: 'seller', position: { x: 0, y: 210 }, data: { label: label('Seller', 'checks ENS and credit') }, style: DARK },
  { id: 'netted', position: { x: 300, y: 120 }, data: { label: label('Netted', 'clearing contract', false) }, style: SUN },
  { id: 'solver', position: { x: 300, y: 300 }, data: { label: label('Solvers', 'find debt loops') }, style: DARK },
  { id: 'cleared', position: { x: 600, y: 30 }, data: { label: label('Cleared debt', 'offset in loops') }, style: DARK },
  { id: 'officer', position: { x: 600, y: 210 }, data: { label: label('Risk officer', 'credit · bridge · default') }, style: DARK },
  { id: 'audit', position: { x: 880, y: 210 }, data: { label: label('HCS audit', 'decision + outcome') }, style: DARK },
];

const SOLID = { stroke: 'rgba(243,240,232,0.45)', strokeWidth: 1.5 };
const DASH = { stroke: 'rgba(243,240,232,0.3)', strokeWidth: 1.5, strokeDasharray: '5 4' };
const GOLD = { stroke: '#f3e085', strokeWidth: 2 };
const arrow = (color: string) => ({ type: MarkerType.ArrowClosed, color, width: 14, height: 14 });

const edges: Edge[] = [
  { id: 'b-n', source: 'buyer', target: 'netted', label: 'sign IOU', type: 'smoothstep', style: GOLD, markerEnd: arrow('#f3e085') },
  { id: 's-n', source: 'seller', target: 'netted', label: 'issue IOU', type: 'smoothstep', style: SOLID, markerEnd: arrow('rgba(243,240,232,0.45)') },
  { id: 'sv-n', source: 'solver', target: 'netted', label: 'propose clearing', type: 'smoothstep', style: DASH, markerEnd: arrow('rgba(243,240,232,0.3)') },
  { id: 'n-c', source: 'netted', target: 'cleared', label: 'net the loop', type: 'smoothstep', style: SOLID, markerEnd: arrow('rgba(243,240,232,0.45)') },
  { id: 'n-o', source: 'netted', target: 'officer', label: 'manage risk', type: 'smoothstep', style: SOLID, markerEnd: arrow('rgba(243,240,232,0.45)') },
  { id: 'o-a', source: 'officer', target: 'audit', label: 'log decision', type: 'smoothstep', style: DASH, markerEnd: arrow('rgba(243,240,232,0.3)') },
];

/** Draggable illustration of the Netted protocol. */
export function FlowDiagram() {
  const [nodes, , onNodesChange] = useNodesState(initialNodes);

  return (
    <div className="rf-dark w-full h-[460px]">
      <ReactFlow
        nodes={nodes}
        onNodesChange={onNodesChange}
        edges={edges}
        fitView
        fitViewOptions={{ padding: 0.15 }}
        proOptions={{ hideAttribution: true }}
        nodesConnectable={false}
        edgesFocusable={false}
        zoomOnScroll={false}
        panOnScroll={false}
        preventScrolling={false}
        zoomOnDoubleClick={false}
        minZoom={0.4}
        maxZoom={1.4}
      >
        <Background variant={BackgroundVariant.Lines} gap={44} color="rgba(243,240,232,0.05)" />
      </ReactFlow>
    </div>
  );
}
