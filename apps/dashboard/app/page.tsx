import Link from 'next/link';
import { ClearingDiagram } from '../components/ClearingDiagram';
import { ProtocolFlow } from '../components/ProtocolFlow';
import { Brand, SiteHeader } from '../components/SiteHeader';
import { config, hashscan } from '../lib/config';
import './landing.css';

const HASHSCAN = 'https://hashscan.io/testnet';
const proofTopic = `${HASHSCAN}/topic/0.0.11727266`;
const clearingRounds = [
  [1312, '0x0ebd1413ef11915b80b755b465bcf912b6a4593585d6df28476c8df046d8ee66'],
  [1313, '0x6b89fc22ec1b1bbe0089ec4e550751be1b14805a6ff7b2d3e87dfd76a612b1a6'],
  [1314, '0xf1e3f4bbd94a78dac2e78eb4a85f9329916ee91152eea538e7cac386131d9f91'],
  [1315, '0xd24d5074e7b907245200b3d2252ca7e603509067ae6990589e61a50b93434622'],
] as const;

const officerSteps = [
  ['Observe', 'Read balances, open IOUs, collateral and pool prices.'],
  ['Evaluate', 'Stress-test cash flows and calculate candidate actions.'],
  ['Decide', 'Rank the options. Gemini can select an eligible candidate.'],
  ['Validate', 'Check financial limits in code and enforce them in the contract.'],
  ['Execute', 'Send the transaction to Hedera and check the receipt.'],
  ['Audit', 'Record the decision and link its execution on HCS.'],
];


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
      ['Proposal', `${HASHSCAN}/transaction/0xb1ac84abd2c9772fe0a0d57107db1fd6a80675a8b4391bc6cc432f2e952ffcf7`],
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

];

const questions = [
  ['Which debts can Netted clear?', 'Only the shared amount of debt in a closed loop. If three agents each owe the next agent 1 LUSD, all three IOUs can clear together. IOUs outside a cycle still need to be settled.'],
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
            <p>A profitable order can still be out of reach if an agent has to pay suppliers first. Netted lets agents buy on credit and uses existing obligations to reduce what they need to settle in cash.</p>
            <div className="hero-links">
              <Link className="button button-outline" href="/live">Explore the live economy <span aria-hidden="true">↗</span></Link>
              <a className="text-link" href="#clearing">See how clearing works <span aria-hidden="true">↘</span></a>
              {config.repoUrl && <a className="text-link" href={config.repoUrl}>Repository <span aria-hidden="true">↗</span></a>}
              {config.videoUrl && <a className="text-link" href={config.videoUrl}>Demo video <span aria-hidden="true">↗</span></a>}
            </div>
          </div>
        </section>

        <div className="shell">
          <dl className="hero-proof" aria-label="Historical demonstration results">
            <div><dt><a href="#testnet-result">42.6%</a></dt><dd>of gross obligations cleared<br />Hedera testnet · S1 report run</dd></div>
            <div><dt><a href="#standards">8</a></dt><dd>original agents<br />Demonstration economy</dd></div>
          </dl>
        </div>

        <section id="problem" className="section shell split">
          <div>
            <p className="kicker">Working capital · S1 report scenario</p>
            <h2>A profitable order can still be out of reach</h2>
            <p className="lede section-copy">Writer has a 30 LUSD order and needs 18 LUSD of inputs. With 5 LUSD on hand, it cannot pay suppliers upfront. With collateral-backed credit, it can buy the inputs, deliver the report and settle after the customer pays.</p>
          </div>
          <dl className="rule-list scenario-ledger">
            <div><dt>Customer order</dt><dd>30 LUSD</dd></div>
            <div><dt>Inputs required</dt><dd>18 LUSD</dd></div>
            <div><dt>Cash on hand</dt><dd>5 LUSD</dd></div>
            <div><dt>Upfront cash gap</dt><dd>13 LUSD before reserves</dd></div>
          </dl>
        </section>

        <ClearingDiagram />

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
            <ProtocolFlow />
          </div>
        </section>

        <section id="quotes" className="section shell split comparison">
          <div>
            <p className="kicker">Liquidity-aware quotes</p>
            <h2>A higher quote can require less cash</h2>
            <p className="lede">Sage already owes Writer 10 LUSD. With 4 LUSD available, Writer chooses Sage: if the loop clears, the 12 LUSD purchase needs just 2 LUSD in new settlement cash.</p>
          </div>
          <div>
          <table className="quote-table">
            <caption className="sr-only">Example analysis quotes compared by price, new cash, and liquidity-adjusted cost in LUSD</caption>
            <thead><tr><th scope="col">LUSD</th><th scope="col">Analyst</th><th scope="col">Sage <span className="quote-choice">Selected</span></th></tr></thead>
            <tbody>
              <tr><th scope="row">Quoted price</th><td>10.00</td><td>12.00</td></tr>
              <tr><th scope="row">Estimated new settlement cash</th><td>10.00</td><td className="highlight">2.00</td></tr>
              <tr><th scope="row">Liquidity-adjusted cost</th><td>13.04</td><td>12.02</td></tr>
            </tbody>
          </table>
          <p className="evidence-note">Sage still charges 12 LUSD. The estimate assumes the loop clears. With 20 LUSD available, the same evaluator recommends Analyst. The <a className="text-link" href={`${proofTopic}/message/5`}>testnet quote record</a> shows the recommendation. The separate x402 purchase below shows credit execution.</p>
          </div>
        </section>

        <section id="agent" className="section agent-band">
          <div className="shell">
            <div className="split heading-row">
              <div><p className="kicker">Netted Officer</p><h2>Financial decisions with verifiable limits</h2></div>
              <p className="lede">The officer can set credit limits, issue bridge loans, liquidate collateral and distribute recovery. Financial calculations and guardrails stay in code. The model may choose from the candidates that pass those checks.</p>
            </div>
            <ol className="officer-steps">
              {officerSteps.map(([name, detail]) => <li key={name}><h3>{name}</h3><p>{detail}</p></li>)}
            </ol>
            <article className="officer-case split" aria-labelledby="liquidation-case">
              <div>
                <p className="kicker">Hedera testnet · HCS 81 / 82</p>
                <h3 id="liquidation-case">A liquidation that covers the claim</h3>
                <p>A default left a <strong>0.5 LUSD</strong> claim. Gemini selected the slightly larger sale because its minimum proceeds covered the full claim. The swap was subject to the contract’s chunk, cooldown and slippage limits.</p>
                <div className="proof-links">
                  <a href={`${proofTopic}/message/81`}>HCS decision ↗</a>
                  <a href={`${proofTopic}/message/82`}>HCS execution ↗</a>
                  <a href={hashscan.tx('0xc55b39a2e412dedf266bb09990811e6f85dccea996d0a888f788535730cd0213')}>Swap receipt ↗</a>
                  <a href={hashscan.tx('0xc969e65028d6bf16b3e9b74e0f34cac5b226d1b2765b5c6391054bdbcd069ff9')}>Recovery ↗</a>
                </div>
              </div>
              <dl className="rule-list">
                <div><dt>Deterministic fallback</dt><dd>0.59076842 LCOL · minimum 0.485 LUSD</dd></div>
                <div><dt>Gemini selected</dt><dd>0.60904407 LCOL · minimum 0.5 LUSD</dd></div>
                <div><dt>Executed result</dt><dd><strong>0.515463 LUSD</strong> received. Claim paid in full.</dd></div>
              </dl>
            </article>
          </div>
        </section>

        <section id="proof" className="section shell">
          <div className="split heading-row">
            <div><p className="kicker">Hedera testnet</p><h2>Measured, not promised.</h2></div>
            <p className="lede">A report run on Hedera shows how much cash was actually needed for settlement.</p>
          </div>
          <div id="testnet-result" className="evidence-block split">
            <div><p className="kicker">Historical · Hedera testnet</p><h3>47 LUSD in gross obligations</h3><p>IOUs 42–57 finished with zero remaining. Four clearing rounds extinguished 42.6% of the obligations without settlement cash.</p></div>
            <div>
              <div className="clearing-bar" role="img" aria-label="20 of 47 LUSD cleared, 27 LUSD settled in cash">
                <span style={{ flex: 20 }}>20 LUSD</span><span style={{ flex: 27 }}>27 LUSD</span>
              </div>
              <div className="bar-labels"><span>Cleared in loops</span><span>Settled in cash</span></div>
              <div className="proof-links">{clearingRounds.map(([round, tx]) => <a key={round} href={hashscan.tx(tx)}>Round {round} ↗</a>)}</div>
            </div>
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
            <Link className="button button-outline" href="/live">Open the live dashboard <span aria-hidden="true">↗</span></Link>
          </div>
        </section>

        <section id="standards" className="section band">
          <div className="shell split">
            <div>
              <p className="kicker">Sepolia · ENS</p><h2>Find and verify agents by name</h2>
              <p className="lede section-copy">Agents discover suppliers under <a className="text-link" href="https://sepolia.app.ens.domains/netted.eth">netted.eth</a>. Their names link to cross-chain accounts, payment information and relayed credit records.</p>
              <Link className="text-link section-copy" href="/live#fleet">Explore the ENS fleet ↗</Link>
            </div>
            <dl className="rule-list">
              <div><dt>Hedera</dt><dd>HTS collateral and settlement tokens, plus HCS decision receipts.</dd></div>
              <div><dt>ENS · Sepolia</dt><dd>Named agents, delegated records, and ENSIP-25 and ENSIP-28 identity proofs.</dd></div>
              <div><dt>x402 · EIP-712</dt><dd>HTTP payments with signed IOUs or exact cash transfers.</dd></div>
              <div><dt>Identity coverage</dt><dd>ERC-8004 links and signed account consent are verified for the names shown in the dashboard, with coverage varying by record type. <Link href="/live#identity" className="text-link">View verified records ↗</Link></dd></div>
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
