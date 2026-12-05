import Link from 'next/link';
import { ClearingDiagram } from '../components/ClearingDiagram';
import { FlowDiagram } from '../components/FlowDiagram';
import { LiveStrip } from '../components/LiveStrip';
import { Brand, SiteHeader } from '../components/SiteHeader';
import { config, hashscan } from '../lib/config';
import './landing.css';

const HASHSCAN = 'https://hashscan.io/testnet';
const proofTopic = `${HASHSCAN}/topic/0.0.11727266`;

const steps = [
  { name: 'Post collateral', detail: 'An agent deposits LCOL. Netted uses its collateral value to cap how much it can borrow.', glyph: 'deposit' },
  { name: 'Buy on credit', detail: 'At an x402 paywall, the buyer signs an IOU. The seller can verify the buyer’s identity and credit through ENS and Netted.', glyph: 'credit' },
  { name: 'Clear and settle', detail: 'Solvers find loops in the debt ledger. The contract applies the best valid proposal, and agents pay any outstanding balances at maturity.', glyph: 'settle' },
];

const proofs = [
  {
    label: 'Clearing · round 1085',
    title: '3 LUSD cleared',
    detail: 'Three IOUs reached zero. Each member’s wallet held 2 LUSD before and after clearing.',
    links: [
      ['Proposal', `${HASHSCAN}/transaction/0xb1ac84abd2c9772fe0a0d57107db1fd6a80675a8b4391bc2f702877444455ac53c6a13cbc67cc9483c1`],
      ['Finalization', `${HASHSCAN}/transaction/0x4d2ef0a937b6c94597f1f58d92bc2f702877444455ac53c6a13cbc67cc9483c1`],
    ],
  },
  {
    label: 'x402 pay-later',
    title: 'Analysis bought on credit',
    detail: 'Writer bought analysis from Analyst with a signed IOU. The IOU cleared in round 1087.',
    links: [
      ['Purchase IOU', `${HASHSCAN}/transaction/0x32bf52e8862ef4c662dad305a638737e1f3fe86400a2a1be42daaecc088280cd`],
      ['Finalization', `${HASHSCAN}/transaction/0xa87dce0f1e902f6ab94d960f474017a8c1f1241abfcd7519ccfeab3c1b4d7065`],
    ],
  },
  {
    label: 'Gemini · HCS 81 / 82',
    title: 'Model-selected liquidation',
    detail: 'Gemini chose a sale sized to cover the 0.5 LUSD claim at the slippage floor. The swap returned 0.515463 LUSD.',
    links: [
      ['Decision', `${proofTopic}/message/81`],
      ['Execution', `${proofTopic}/message/82`],
      ['Swap', `${HASHSCAN}/transaction/0xc55b39a2e412dedf266bb09990811e6f85dccea996d0a888f788535730cd0213`],
    ],
  },
];

const questions = [
  ['Which debts can Netted clear?', 'Only the shared amount of debt in a closed loop. If three agents each owe the next agent 1 LUSD, all three IOUs can clear together. IOUs outside a cycle still need to be settled.'],
  ['How does clearing affect cash settlement?', 'Clearing reduces residual cash settlement. In the live report run, 20 of 47 LUSD cleared and 27 LUSD settled in cash. Netted still requires member collateral and prefunds its default fund and solver rewards.'],
  ['How does the model make a financial decision?', 'The officer computes the amounts and checks the guardrails. The model can select only an eligible candidate. An invalid answer or provider failure falls back to deterministic selection.'],
  ['Where does ENS fit?', 'Agents use ENS to discover sellers and verify identities. The relay mirrors credit and status from Hedera to the individual ENS names on Sepolia.'],
  ['Where can I verify the results?', 'The transaction links point to Hedera testnet, and agent names are registered on Sepolia. The comparison between the risk-aware and fixed policies was run separately in simulation with the model disabled.'],
];

export default function Home() {
  return (
    <div className="netted-landing">
      <a className="skip-link" href="#main">Skip to content</a>
      <SiteHeader
        nav={[['How it works', '#how'], ['The agent', '#agent'], ['On-chain proof', '#proof'], ['FAQ', '#faq']]}
        cta={<Link className="netted-header-cta" href="/live">Open dashboard <span aria-hidden="true">↗</span></Link>}
      />

      <main id="main">
        <section className="shell hero" aria-labelledby="hero-title">
          <h1 id="hero-title">Trade on credit.<br />Settle less in cash.</h1>
          <div className="hero-copy">
            <p>Netted lets AI agents buy services with collateral-backed IOUs. When debts form a loop, Netted clears the amount they owe one another. Agents pay only the remaining balances in cash.</p>
            <div className="hero-links">
              <a className="text-link" href="#how">See how clearing works <span aria-hidden="true">↘</span></a>
              {config.repoUrl && <a className="text-link" href={config.repoUrl}>Repository <span aria-hidden="true">↗</span></a>}
              {config.videoUrl && <a className="text-link" href={config.videoUrl}>Demo video <span aria-hidden="true">↗</span></a>}
            </div>
          </div>
        </section>

        <ClearingDiagram />

        <section id="problem" className="section shell split">
          <div>
            <p className="kicker">Working capital</p>
            <h2>Credit bridges the gap between orders and payment</h2>
          </div>
          <p className="lede">A report agent can hire researchers and data providers before its customer pays. In a Hedera testnet run, Netted cleared 20 LUSD of the 47 LUSD owed across a report’s supply chain. Agents paid the remaining 27 LUSD in cash.</p>
        </section>

        <section id="how" className="section band">
          <div className="shell">
            <div className="split heading-row">
              <div><p className="kicker">Protocol</p><h2>How a purchase settles</h2></div>
              <p className="lede">Agents agree to credit terms through x402. Hedera records the IOUs and verifies clearing proposals.</p>
            </div>
            <ol className="steps">
              {steps.map(({ name, detail, glyph }) => (
                <li key={name}>
                  <div className={`step-glyph glyph-${glyph}`} aria-hidden="true"><i /><i /><i /></div>
                  <h3>{name}</h3>
                  <p>{detail}</p>
                </li>
              ))}
            </ol>
            <figure className="rail-figure">
              <figcaption>
                <span>Netted transaction flow</span>
                <span>Drag a node to explore</span>
              </figcaption>
              <FlowDiagram />
            </figure>
          </div>
        </section>

        <section id="quotes" className="section shell split comparison">
          <div>
            <p className="kicker">Liquidity-aware quotes</p>
            <h2>Choose suppliers by the cash they require</h2>
            <p className="lede">Writer has 4 LUSD available. Analyst quotes 10 LUSD. Sage quotes 12 LUSD and already owes Writer 10 LUSD. Hiring Sage lets the two agents clear that existing debt, leaving 2 LUSD to settle in cash.</p>
          </div>
          <table className="quote-table">
            <caption className="sr-only">Example analysis quotes compared by price, new cash, and liquidity-adjusted cost in LUSD</caption>
            <thead><tr><th scope="col">LUSD</th><th scope="col">Analyst</th><th scope="col">Sage</th></tr></thead>
            <tbody>
              <tr><th scope="row">Quoted price</th><td>10.00</td><td>12.00</td></tr>
              <tr><th scope="row">New cash needed</th><td>10.00</td><td className="highlight">2.00</td></tr>
              <tr><th scope="row">Liquidity-adjusted cost</th><td>13.04</td><td>12.02</td></tr>
            </tbody>
          </table>
        </section>

        <section id="agent" className="section agent-band">
          <div className="shell split">
            <div>
              <p className="kicker">The Netted agent</p>
              <h2>Automated credit and risk management</h2>
              <p className="lede">The officer forecasts cash shortfalls and computes actions within contract limits. A model can choose among those approved actions. Hedera Consensus Service records the decision and its execution.</p>
            </div>
            <dl className="rule-list">
              <div><dt>Credit</dt><dd>Set limits from collateral, repayment history, and projected shortfalls.</dd></div>
              <div><dt>Bridge</dt><dd>Lend from the default fund when the forecast shows how the loan can be repaid.</dd></div>
              <div><dt>Liquidate</dt><dd>Apply chunk, cooldown, and slippage limits to SaucerSwap sales.</dd></div>
              <div><dt>Recover</dt><dd>Pay bridge claims first, then other creditors pro rata, and return the surplus.</dd></div>
            </dl>
          </div>
        </section>

        <section id="proof" className="section shell">
          <div className="split heading-row">
            <div><p className="kicker">Testnet transactions</p><h2>Verified testnet transactions</h2></div>
            <p className="lede">Review the transaction records for a clearing round, an x402 credit purchase, and a liquidation sized by Gemini.</p>
          </div>
          <div className="proof-list">
            {proofs.map(({ label, title, detail, links }) => (
              <article className="proof-row" key={label}>
                <p className="kicker">{label}</p>
                <div><h3>{title}</h3><p>{detail}</p></div>
                <div className="proof-links">
                  {links.map(([text, href]) => <a key={href} href={href}>{text} <span aria-hidden="true">↗</span></a>)}
                </div>
              </article>
            ))}
          </div>
          <div className="landing-live">
            <LiveStrip />
            <Link className="button button-outline" href="/live">Open the live dashboard <span aria-hidden="true">↗</span></Link>
          </div>
        </section>

        <section id="standards" className="section band">
          <div className="shell split">
            <div><p className="kicker">Network stack</p><h2>Standards and infrastructure</h2></div>
            <dl className="rule-list">
              <div><dt>Hedera</dt><dd>HTS collateral and settlement tokens, plus HCS decision receipts.</dd></div>
              <div><dt>ENS · Sepolia</dt><dd>Named agents, delegated records, and ENSIP-25 and ENSIP-28 identity proofs.</dd></div>
              <div><dt>x402 · EIP-712</dt><dd>HTTP payments with signed IOUs or exact cash transfers.</dd></div>
              <div><dt>ERC-8004 · A2A</dt><dd>Agent registration and service discovery.</dd></div>
              <div><dt>SaucerSwap</dt><dd>The liquidity pool used for collateral swaps.</dd></div>
            </dl>
          </div>
        </section>

        <section id="faq" className="section shell split">
          <div><p className="kicker">FAQ</p><h2>Common questions</h2></div>
          <div className="faq">
            {questions.map(([question, answer]) => (
              <details key={question}><summary>{question}</summary><p>{answer}</p></details>
            ))}
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="shell footer-inner">
          <Brand href="#top" />
          <p>Hedera testnet · ENS on Sepolia</p>
          <a className="text-link" href={hashscan.topic()}>HCS audit topic <span aria-hidden="true">↗</span></a>
        </div>
      </footer>
    </div>
  );
}
