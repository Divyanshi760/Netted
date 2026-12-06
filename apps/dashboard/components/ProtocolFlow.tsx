'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';

const FlowDiagram = dynamic(() => import('./FlowDiagram').then(module => module.FlowDiagram), {
  ssr: false,
  loading: () => <div className="state" role="status">Loading the protocol diagram</div>,
});

export function ProtocolFlow() {
  const [opened, setOpened] = useState(false);

  return (
    <details data-reveal className="rail-figure" onToggle={event => {
      if (event.currentTarget.open) setOpened(true);
    }}>
      <summary>Explore the protocol diagram</summary>
      <p>Follow a signed IOU from purchase to clearing and see where the officer acts. Drag nodes to explore.</p>
      {opened && <FlowDiagram />}
    </details>
  );
}
