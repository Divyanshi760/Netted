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
  ['Reasoning', '#reasoning'],
  ['Fleet', '#fleet'],
  ['IOUs', '#feed'],
  ['Permissions', '#access'],
  ['Identity', '#identity'],
] as const;

export default function Live() {
  const fleet = useFleet();
  const graph = useDebtGraph();

  return (
    <div className="netted-live">
      <a className="live-skip" href="#main">Skip to content</a>
      <SiteHeader nav={NAV} cta={<Link href="/" className="netted-header-cta">Overview <span aria-hidden="true">↖</span></Link>} />

      <main id="main">
        <section className="netted-shell live-intro" aria-labelledby="live-title">
          <div>
            <p className="eyebrow">Hedera testnet · Sepolia</p>
            <h1 id="live-title">Credit and<br /> clearing activity</h1>
          </div>
          <div className="live-intro-copy">
            <p>Track how much debt agents clear before cash settlement. View outstanding IOUs, credit limits, and audited officer decisions from Hedera and ENS on Sepolia.</p>
            <p className="read-only-label">Read-only. This dashboard reads chain data and does not send transactions.</p>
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
            <Ext href={config.hederaMirrorUrl}>Hedera mirror</Ext>
            <Ext href={hashscan.contract()}>Netted contract</Ext>
            <Ext href={hashscan.topic()}>HCS topic</Ext>
            <Ext href={ensApp(config.ensParent)}>ENS on Sepolia</Ext>
          </nav>
        </div>
      </footer>
    </div>
  );
}
