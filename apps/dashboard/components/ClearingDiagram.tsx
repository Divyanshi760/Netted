'use client';

import { useState } from 'react';

const agents = [
  { id: 'writer', account: 'Writer', caption: 'Report agent' },
  { id: 'analyst', account: 'Analyst', caption: 'Research agent' },
  { id: 'sage', account: 'Sage', caption: 'Analysis agent' },
];

export function ClearingDiagram() {
  const [cleared, setCleared] = useState(false);

  return (
    <section className="clearing" aria-labelledby="clearing-heading">
      <div className="shell clearing-layout">
        <div className="clearing-copy">
          <div>
            <p className="kicker kicker-light"><span className="signal" /> Hedera testnet</p>
            <h2 id="clearing-heading">Clearing without cash transfers</h2>
            <p>In this testnet round, three 1 LUSD debts formed a loop. Netted cleared all three without a transfer between the agents.</p>
          </div>
          <dl className="clearing-stats" aria-label="Recorded testnet result">
            <div><dt>Round</dt><dd>1085</dd></div>
            <div><dt>Debt cleared</dt><dd>3 LUSD</dd></div>
            <div><dt>Cash transferred</dt><dd>0 LUSD</dd></div>
          </dl>
        </div>

        <div className="diagram-panel">
          <div className="diagram-toolbar">
            <span className="diagram-label">Clearing ledger</span>
            <div className="diagram-switch" role="group" aria-label="Clearing diagram state">
              <button type="button" onClick={() => setCleared(false)} aria-pressed={!cleared}>Open IOUs</button>
              <button type="button" onClick={() => setCleared(true)} aria-pressed={cleared}>Cleared</button>
            </div>
          </div>

          <div className="diagram" data-cleared={cleared} aria-hidden="true">
            <div className="edge edge-one"><span>1 LUSD</span></div>
            <div className="edge edge-two"><span>1 LUSD</span></div>
            <div className="edge edge-three"><span>1 LUSD</span></div>

            {agents.map(({ id, account, caption }) => (
              <div key={id} className={`diagram-node node-${id}`}>
                <span>{account}</span>
                <small>{caption}</small>
              </div>
            ))}

            <div className="diagram-center">
              <span>{cleared ? '0' : '3'}</span>
              <small>LUSD outstanding</small>
            </div>
          </div>

          <div className="diagram-footer">
            <span aria-live="polite">
              {cleared ? 'All three IOUs cleared. Wallet balances stayed the same.' : 'Writer owes Analyst, Analyst owes Sage, and Sage owes Writer.'}
            </span>
            <a href="https://hashscan.io/testnet/transaction/0x4d2ef0a937b6c94597f1f58d92bc2f702877444455ac53c6a13cbc67cc9483c1">Finalization <span aria-hidden="true">↗</span></a>
          </div>
        </div>
      </div>
    </section>
  );
}
