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
    <details className="rail-figure" onToggle={event => {
      if (event.currentTarget.open) setOpened(true);
    }}>
      <summary>Explore the protocol diagram</summary>
      <p>Drag a node to see how purchases, clearing and the officer’s audit connect.</p>
      {opened && <FlowDiagram />}
    </details>
  );
}
