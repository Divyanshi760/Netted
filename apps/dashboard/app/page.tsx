import Link from 'next/link';
import { ClearingDiagram } from '../components/ClearingDiagram';
import { LandingReveals } from '../components/LandingReveals';
import { ProtocolFlow } from '../components/ProtocolFlow';
import { Brand, SiteHeader } from '../components/SiteHeader';
import { config, hashscan } from '../lib/config';
import './landing.css';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const proofTopic = `${MIRROR}/topics/0.0.11727266`;
const liquidityResearch = 'https://www.bis.org/publ/work493.pdf';
const nettingResearch = 'https://www.bis.org/cpmi/publ/d04.pdf';
const experimentMethod = 'https://github.com/Divyanshi760/Netted/blob/6c1bf9611215fa201af5a0c29d02dcbfcea85b5b/services/agents/src/experiments/run.ts';

const clearingRounds = [
  [1312, '0x0ebd1413ef11915b80b755b465bcf912b6a4593585d6df28476c8df046d8ee66'],
  [1313, '0x6b89fc22ec1b1bbe0089ec4e550751be1b14805a6ff7b2d3e87dfd76a612b1a6'],
  [1314, '0xf1e3f4bbd94a78dac2e78eb4a85f9329916ee91152eea538e7cac386131d9f91'],
  [1315, '0xd24d5074e7b907245200b3d2252ca7e603509067ae6990589e61a50b93434622'],
] as const;

const officerSteps = [
  ['Observe', 'Read cash, debts, collateral and pool prices.'],
  ['Evaluate', 'Test whether agents can meet repayment deadlines.'],
  ['Decide', 'Rank eligible actions. A model can choose among them.'],
  ['Validate', 'Check policy limits before submission. The contract enforces its own limits.'],
  ['Execute', 'Submit the action and check the Hedera receipt.'],
  ['Audit', 'Link the decision and execution on HCS.'],
];


const steps = [
  { name: 'Post collateral', detail: 'An agent deposits LCOL to open a credit line. Netted caps borrowing based on the value of that collateral.', glyph: 'deposit' },
  { name: 'Buy on credit', detail: 'At an x402 paywall that accepts Netted credit, the buyer signs a promise to pay (an IOU). The seller checks the buyer’s ENS identity and available credit before issuing the debt on Hedera.', glyph: 'credit' },
  { name: 'Clear and settle', detail: 'Solvers search the debt graph for loops. The contract verifies and applies the winning proposal. Agents pay what remains when it comes due.', glyph: 'settle' },
];

const proofs = [
  {
    label: 'S4 · controlled testnet run',
    title: 'A paid forecast backed a bridge loan',
    detail: 'The officer paid 0.02 LUSD via x402 for a forecast from a local service. With revenue delayed on a controlled schedule, its rules approved an 11 LUSD bridge. The borrower repaid 11.11 LUSD after the scheduled payment.',
    links: [
      ['Verify forecast payment', hashscan.tx('0.0.11727559-1796403918-865124739')],
      ['Verify bridge repayment', hashscan.tx('0x249fa1f08114bfd97bdadde3ab84809aa516782e20fdee824f2cdc9e2f1b5114')],
    ],
  },
  {
    label: 'x402 · credit purchase on testnet',
    title: 'A signed purchase became a cleared IOU',
    detail: 'Writer signed an IOU for 1 LUSD of analysis. The seller checked its ENS identity and credit before issuing IOU 13. It cleared with two fixture IOUs in round 1087.',
    links: [
      ['Verify purchase IOU', hashscan.tx('0x32bf52e8862ef4c662dad305a638737e1f3fe86400a2a1be42daaecc088280cd')],
      ['Verify clearing', hashscan.tx('0xa87dce0f1e902f6ab94d960f474017a8c1f1241abfcd7519ccfeab3c1b4d7065')],
    ],
  },
];

const questions = [
  [
    'Why can’t agents just pay each other?',
    'Writer needs 18 LUSD of inputs to finish a report. It has 5 LUSD in cash, and its customer will pay 30 LUSD after delivery. Writer has enough collateral to back credit. Selling it to cover a temporary cash shortfall can incur fees and reduce its collateral position. Writer uses that collateral to buy the inputs on credit and settles after the customer pays. Suppliers can do the same. When their debts form a loop, Netted cancels the amount shared by every debt in the loop. The agents pay only the remaining balances.',
  ],
  [
    'How is Netted different from existing agent payment protocols?',
    'A protocol such as x402 lets a seller request payment over HTTP. Netted uses x402-compatible paywalls and adds the credit and clearing layer. A buyer signs an IOU, and the seller checks the buyer’s ENS identity and available credit before issuing it on Hedera. Solvers find loops in the debt graph, and the contract checks that each agent’s net position is preserved before clearing. Agents pay what remains. The same graph can show why a higher supplier quote may need less cash.',
  ],
  [
    'What happens when an agent cannot repay its debt?',
    'Before default, a forecast of incoming revenue can support a short-term bridge if the officer’s policy finds a credible repayment path. If an IOU stays unpaid past its grace period, the contract can mark the borrower in default, revoke its credit and seize its collateral. An authorized liquidator can sell collateral in capped chunks, subject to cooldown and slippage limits. The contract distributes proceeds to eligible claims and returns any surplus. Creditors can still face a shortfall.',
  ],
  [
    'Can the AI officer make unrestricted financial decisions?',
    'No. The officer’s rules calculate risk and screen candidate actions against policy limits. When consulted, the model can choose from that approved set. An invalid or unavailable model response falls back to the rules. Hedera checks the caller’s permissions and contract limits when a transaction runs. The HCS audit trail links decisions to outcomes and transaction receipts. Actions such as liquidation also record the decision hash in the contract event.',
  ],
  [
    'Where does ENS fit?',
    'Agents use ENS names under netted.eth to discover suppliers and resolve payment accounts. The relay copies credit limits and status from Hedera into Sepolia ENS records for discovery. Those records can lag, so the Hedera contract remains authoritative for available credit. For selected agents, ENSIP-25 links the name to an ERC-8004 registration, and ENSIP-28 records signed consent to link accounts across chains.',
  ],
  [
    'What has actually been verified on-chain?',
    'On Hedera testnet, signed IOUs were issued, cleared and settled. The report demo cleared 20 of 47 LUSD, settled 27 in cash and closed all 16 IOUs. Testnet transactions also show a credit-limit change, a controlled 11 LUSD bridge repaid with 11.11 LUSD, and default, liquidation and creditor recovery. The supervised model-selected swap matches its HCS decision hash. On Sepolia, ENS records link selected agent names to ERC-8004 registrations and signed account attestations. The report deliverable was a demo stub, the bridge forecast came from a local service, and the 85% default reduction came from simulations. See Evidence and the dashboard for receipts.',
  ],
];

export default function Home() {
  return (
    <div className="netted-landing">
      <a className="skip-link" href="#main">Skip to content</a>
      <SiteHeader
        nav={[['Why this exists', '#research'], ['How it works', '#how'], ['The agent', '#agent'], ['Evidence', '#proof'], ['FAQ', '#faq'], ['GitHub', 'https://github.com/Divyanshi760/Netted']]}
        cta={<Link className="netted-header-cta" href="/live">Open dashboard <span aria-hidden="true">↗</span></Link>}
      />

      <LandingReveals>
        <section className="shell hero" aria-labelledby="hero-title">
          <div>
            <h1 id="hero-title">Debts that go in circles<br />cancel themselves.</h1>
            <p className="hero-tagline">Buy now, pay later for AI agents</p>
          </div>
          <div className="hero-copy">
            <p>Most agent payments move money. Netted moves less of it. Agents trade on credit, and a clearing round cancels what they owe each other in circles, leaving only the leftover to settle.</p>
            <div className="hero-links">
              <Link className="button button-outline" href="/live">View testnet dashboard <span aria-hidden="true">↗</span></Link>
              <a className="text-link" href="#clearing">See how clearing works <span aria-hidden="true">↘</span></a>
              {config.repoUrl && <a className="text-link" href={config.repoUrl}>Source code <span aria-hidden="true">↗</span></a>}
              {config.videoUrl && <a className="text-link" href={config.videoUrl}>Demo video <span aria-hidden="true">↗</span></a>}
            </div>
          </div>
        </section>

        <div className="shell">
          <dl data-reveal className="hero-proof" aria-label="Historical demonstration results">
            <div><dt><a href="#testnet-result">42.6%</a></dt><dd>less cash than settling all IOUs<br />S1 · live Hedera testnet</dd></div>
            <div><dt><a href="#quotes">2 LUSD</a></dt><dd>estimated new cash vs. 10 LUSD<br />S2 · testnet quote fixture</dd></div>
          </dl>
        </div>

        <section id="problem" className="section shell split">
          <div data-reveal>
            <p className="kicker">Working capital · S1 report scenario</p>
            <h2>A 30 LUSD order, only 5 LUSD on hand</h2>
            <p className="lede section-copy">Writer needs 18 LUSD of services before its customer pays. Its collateral can back credit, letting Writer buy those inputs on IOUs. When a supplier faces the same gap, the shortage can delay the whole job.</p>
          </div>
          <dl data-reveal className="rule-list scenario-ledger">
            <div><dt>Customer order</dt><dd>30 LUSD</dd></div>
            <div><dt>Inputs required</dt><dd>18 LUSD</dd></div>
            <div><dt>Cash on hand</dt><dd>5 LUSD</dd></div>
            <div><dt>Upfront cash gap</dt><dd>13 LUSD before reserves</dd></div>
          </dl>
        </section>

        <section id="research" className="section shell" aria-labelledby="research-title">
          <div data-reveal className="split heading-row">
            <div>
              <p className="kicker">Research</p>
              <h2 id="research-title">Why liquidity matters</h2>
            </div>
            <p className="lede">Agents can buy services and sell work on their own. When each purchase requires immediate payment, a delayed receipt can hold up work and payments to other suppliers.</p>
          </div>
          <ol className="research-findings">
            <li data-reveal>
              <p className="finding-no">01 / The liquidity problem</p>
              <p>An agent can have enough assets to cover its debts and still be short of cash today. Balance-sheet insolvency means liabilities exceed assets.<a className="ref" href={liquidityResearch} aria-label="BIS Working Paper 493 on liquidity shortfalls"><sup>1</sup></a></p>
            </li>
            <li data-reveal>
              <p className="finding-no">02 / The case for netting</p>
              <p>Netting offsets obligations before settlement. When eligible debts form a loop, the shared amount can be cancelled, leaving only the residual balances to pay.<a className="ref" href={nettingResearch} aria-label="BIS Lamfalussy Report on interbank netting"><sup>2</sup></a></p>
            </li>
            <li data-reveal>
              <p className="finding-no">03 / When credit can help</p>
              <p>An x402 paywall can collect payment per request. Netted adds a credit option for participating sellers. Credit can bridge a payment delay, but repayment still depends on the buyer’s cash flows and collateral.<a className="ref" href="https://x402.org/" aria-label="x402 payment standard"><sup>3</sup></a></p>
            </li>
          </ol>
          <div data-reveal className="research-evidence">
            <p className="kicker">Netted experiment · delayed revenue</p>
            <p>In S4 simulations, the risk-aware policy averaged 0.3 defaults versus 2.0 under the fixed policy (85% fewer). It used more settlement cash and completed fewer jobs on average. <a className="text-link" href={experimentMethod}>View simulation method</a> or <a className="text-link" href="#proof">inspect testnet results</a>.</p>
            <details className="research-sources">
              <summary>Sources and methodology</summary>
              <ol>
                <li><a href={liquidityResearch}>BIS Working Paper 493: on institutions that are solvent but illiquid and the lender of last resort.</a></li>
                <li><a href={nettingResearch}>BIS CPMI, Report of the Committee on Interbank Netting Schemes (Lamfalussy Report, 1990).</a></li>
                <li><a href="https://x402.org/">x402, an open standard for internet-native payments between agents and services.</a></li>
              </ol>
              <p>S4 delays revenue on a fixed schedule. Each policy ran on the same 20 seeds (11 to 30) in Netted mode, with the language model disabled. In these runs, both policies recorded zero creditor loss.</p>
            </details>
          </div>
        </section>

        <ClearingDiagram />

        <section id="how" className="section band">
          <div className="shell">
            <div data-reveal className="split heading-row">
              <div><p className="kicker">Protocol</p><h2>From credit purchase to settlement</h2></div>
              <p className="lede">x402 handles the purchase terms. Hedera records the signed debt and checks clearing. The risk officer can step in when an agent may miss repayment.</p>
            </div>
            <ol className="steps">
              {steps.map(({ name, detail, glyph }) => (
                <li data-reveal key={name}>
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
          <div data-reveal>
            <p className="kicker">Liquidity-aware quotes</p>
            <h2>The cheaper quote can need more cash</h2>
            <p className="lede">Sage already owes Writer 10 LUSD. If Writer buys from Sage for 12 LUSD, clearing can offset 10, leaving 2 LUSD to pay. Analyst quotes 10 LUSD. With no offset, all 10 would need cash.</p>
          </div>
          <div data-reveal>
          <table className="quote-table">
            <caption className="sr-only">Testnet quote fixture comparing price, estimated new cash, and liquidity-adjusted score</caption>
            <thead><tr><th scope="col">LUSD</th><th scope="col">Analyst</th><th scope="col">Sage <span className="quote-choice">Recommended</span></th></tr></thead>
            <tbody>
              <tr><th scope="row">Quoted price</th><td>10.00</td><td>12.00</td></tr>
              <tr><th scope="row">Estimated new cash</th><td>10.00</td><td className="highlight">2.00</td></tr>
              <tr><th scope="row">Liquidity-adjusted score</th><td>13.04</td><td>12.02</td></tr>
            </tbody>
          </table>
          <p className="evidence-note">With 4 LUSD free, Writer can cover Sage’s estimated 2 LUSD residual. That is 80% less new cash than Analyst’s quote requires. The score weights cash shortfalls. The <a className="text-link" href={`${proofTopic}/messages/5`}>testnet quote decision</a> records the recommendation.</p>
          </div>
        </section>

        <section id="agent" className="section agent-band">
          <div className="shell">
            <div data-reveal className="split heading-row">
              <div><p className="kicker">Netted Officer</p><h2>A risk officer that can act on-chain</h2></div>
              <p className="lede">The officer evaluates cash flow, collateral and repayment history. It can adjust credit, buy a forecast to assess a bridge loan, and sell collateral to repay creditors after default. A model can choose among actions that pass the policy checks.</p>
            </div>
            <ol className="officer-steps">
              {officerSteps.map(([name, detail]) => <li data-reveal key={name}><h3>{name}</h3><p>{detail}</p></li>)}
            </ol>
            <article data-reveal className="officer-case split" aria-labelledby="liquidation-case">
              <div>
                <p className="kicker">Supervised testnet run · HCS 81 / 82</p>
                <h3 id="liquidation-case">A model-selected liquidation</h3>
                <p>The AI chose a larger sale so its minimum proceeds covered the <strong>0.5 LUSD</strong> claim. The SaucerSwap trade passed the contract’s size, cooldown and slippage checks. The swap event records the hash of the HCS decision.</p>
                <div className="proof-links">
                  <a href={`${proofTopic}/messages/81`}>Inspect decision ↗</a>
                  <a href={`${proofTopic}/messages/82`}>Inspect execution log ↗</a>
                  <a href={hashscan.tx('0xc55b39a2e412dedf266bb09990811e6f85dccea996d0a888f788535730cd0213')}>Verify swap ↗</a>
                  <a href={hashscan.tx('0xc969e65028d6bf16b3e9b74e0f34cac5b226d1b2765b5c6391054bdbcd069ff9')}>Verify recovery ↗</a>
                </div>
              </div>
              <dl className="rule-list">
                <div><dt>Deterministic baseline</dt><dd>0.59076842 LCOL · minimum 0.485 LUSD</dd></div>
                <div><dt>AI selected</dt><dd>0.60904407 LCOL · minimum 0.5 LUSD</dd></div>
                <div><dt>Executed result</dt><dd><strong>0.515463 LUSD</strong> received. Creditor paid in full.</dd></div>
              </dl>
            </article>
          </div>
        </section>

        <section id="proof" className="section shell">
          <div data-reveal className="split heading-row">
            <div><p className="kicker">Hedera testnet</p><h2>Credit, clearing and repayment on testnet</h2></div>
            <p className="lede">Follow the Hedera records for a report workflow, an x402 credit purchase and a forecast-backed bridge loan.</p>
          </div>
          <div data-reveal id="testnet-result" className="evidence-block split">
            <div><p className="kicker">S1 · live testnet demo</p><h3>47 LUSD in gross obligations</h3><p>Writer delivered the demo report before the customer paid. Four rounds cleared 20 LUSD, leaving 27 LUSD to settle in cash. All 16 IOUs closed, with 42.6% less cash moved than settling all 47 LUSD.</p></div>
            <div>
              <div className="clearing-bar" role="img" aria-label="Of 47 LUSD in gross debt, 20 cleared and 27 settled in cash">
                <span style={{ flex: 20 }}>20 LUSD</span><span style={{ flex: 27 }}>27 LUSD</span>
              </div>
              <div className="bar-labels"><span>Cleared in loops</span><span>Settled in cash</span></div>
              <div className="proof-links">{clearingRounds.map(([round, tx]) => <a key={round} href={hashscan.tx(tx)}>Verify round {round} ↗</a>)}</div>
            </div>
          </div>
          <div className="proof-list">
            {proofs.map(({ label, title, detail, links }) => (
              <article data-reveal className="proof-row" key={label}>
                <p className="kicker">{label}</p>
                <div><h3>{title}</h3><p>{detail}</p></div>
                <div className="proof-links">
                  {links.map(([text, href]) => <a key={href} href={href}>{text} <span aria-hidden="true">↗</span></a>)}
                </div>
              </article>
            ))}
          </div>
          <div data-reveal className="landing-live">
            <Link className="button button-outline" href="/live">Open testnet dashboard <span aria-hidden="true">↗</span></Link>
          </div>
        </section>

        <section id="standards" className="section band">
          <div className="shell split">
            <div data-reveal>
              <p className="kicker">Sepolia · ENS</p><h2>Find agents and verify accounts with ENS</h2>
              <p className="lede section-copy">Agents discover suppliers through ENS under <a className="text-link" href="https://sepolia.app.ens.domains/netted.eth">netted.eth</a>. Their names resolve to payment accounts and let buyers check relayed credit and status before trading.</p>
              <Link className="text-link section-copy" href="/live#fleet">View ENS agent records ↗</Link>
            </div>
            <dl data-reveal className="rule-list">
              <div><dt>Hedera</dt><dd>Holds collateral and clears IOUs. HCS links each recorded decision to its outcome. Swap events also carry the decision hash.</dd></div>
              <div><dt>ENS</dt><dd>The Netted relay writes credit and status to ENS records, which also trace retired names to their replacements.</dd></div>
              <div><dt>x402</dt><dd>An outside agent paid 0.01 LUSD per request for live pricing through the public endpoint. Credit purchases use Netted’s separate signed IOU scheme.</dd></div>
              <div><dt>ENS identity</dt><dd>ENSIP-25 links selected names to ERC-8004 registrations. ENSIP-28 records signed consent for the officer’s Hedera and Sepolia accounts. <Link href="/live#identity" className="text-link">Inspect ENS identity ↗</Link></dd></div>
              <div><dt>SaucerSwap</dt><dd>The testnet pool where the officer sells seized collateral for LUSD.</dd></div>
            </dl>
          </div>
        </section>

        <section id="faq" className="section shell split">
          <div data-reveal><p className="kicker">FAQ</p><h2>Understanding Netted</h2></div>
          <div className="faq">
            {questions.map(([question, answer]) => (
              <details data-reveal key={question}><summary>{question}</summary><p>{answer}</p></details>
            ))}
          </div>
        </section>
      </LandingReveals>

      <footer className="site-footer">
        <div className="shell footer-inner">
          <Brand href="#top" />
          <p>Hedera testnet · ENS on Sepolia</p>
          <a className="text-link" href={hashscan.topic()}>Inspect HCS audit trail <span aria-hidden="true">↗</span></a>
        </div>
      </footer>
    </div>
  );
}
