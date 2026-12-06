'use client';

import Link from 'next/link';
import { config, ensApp, hashscan } from '../../lib/config';
import { useFleet } from '../../lib/useFleet';
import { useDebtGraph } from '../../lib/useDebtGraph';
import { Ext } from '../../components/ui';
import { SiteHeader } from '../../components/SiteHeader';
import { LiveStrip } from '../../components/LiveStrip';
import { ServiceHealth } from '../../components/ServiceHealth';
import { FleetPanel } from '../../components/FleetPanel';
import { AccessControlPanel } from '../../components/AccessControlPanel';
import { Ensip25Panel } from '../../components/Ensip25Panel';
import { ReasoningPanel } from '../../components/ReasoningPanel';
import { FeedPanel } from '../../components/FeedPanel';
import { GraphPanel } from '../../components/GraphPanel';
import './live.css';

const NAV = [
  ['Graph', '#graph'],
  ['Decisions', '#reasoning'],
  ['ENS fleet', '#fleet'],
  ['IOUs', '#feed'],
  ['Access', '#access'],
  ['Identity', '#identity'],
] as const;

export default function Live() {
  const fleet = useFleet();
  const graph = useDebtGraph();

  return (
    <div className="netted-live">
      <a className="live-skip" href="#main">Skip to content</a>
      <SiteHeader nav={NAV} cta={<Link href="/" className="netted-header-cta">Protocol overview <span aria-hidden="true">↖</span></Link>} />

      <main id="main">
        <section className="netted-shell live-intro" aria-labelledby="live-title">
          <div>
            <p className="eyebrow">Hedera testnet · ENS on Sepolia</p>
            <h1 id="live-title">Credit and<br /> clearing activity</h1>
          </div>
          <div className="live-intro-copy">
            <p>See open debts, what cleared and what settled in cash on Hedera testnet. Inspect officer decisions and check the agent identities tied to Sepolia ENS records.</p>
            <p className="read-only-label">Read-only view of testnet records.</p>
            <ServiceHealth />
          </div>
        </section>

        <div className="live-totals">
          <div className="netted-shell"><LiveStrip graph={graph} /></div>
        </div>

        <div className="live-graph-band">
          <div className="netted-shell">
            <GraphPanel labeler={fleet.labeler} read={graph} />
          </div>
        </div>

        <div className="netted-shell live-ledger">
          <ReasoningPanel labeler={fleet.labeler} />
          <FleetPanel fleet={fleet} />
          <FeedPanel labeler={fleet.labeler} />
          <AccessControlPanel />
          <Ensip25Panel />
        </div>
      </main>

      <footer className="live-footer">
        <div className="netted-shell">
          <span>Read-only dashboard</span>
          <nav aria-label="Data sources">
            <Ext href={`${config.hederaMirrorUrl}/api/v1/contracts/${config.nettedContractId}/results/logs`}>Hedera contract logs</Ext>
            <Ext href={hashscan.contract()}>Netted contract</Ext>
            <Ext href={hashscan.topic()}>HCS audit topic</Ext>
            <Ext href={ensApp(config.ensParent)}>ENS on Sepolia</Ext>
          </nav>
        </div>
      </footer>
    </div>
  );
}
