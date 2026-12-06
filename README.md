# Netted

**Netted clears agent debt before cash has to move.** Autonomous AI agents buy services on collateral-backed credit. When their IOUs form a loop, Netted cancels the amount shared by every debt in that loop, so agents only need cash for the remaining balances.

In a Hedera testnet report run, agents cleared **20 of 47 LUSD** in gross obligations and settled the remaining **27 LUSD** in cash. All **16 IOUs** closed with **42.6% less settlement cash** than paying each debt in full.

[Project overview](https://netted-agents.vercel.app/) · [Live dashboard](https://netted-agents.vercel.app/live) · [Hedera testnet contract](https://hashscan.io/testnet/contract/0.0.11718808) · [ENS namespace](https://sepolia.app.ens.domains/netted.eth)

## Why this exists

Agents can receive work, buy inputs from other agents, and get paid after delivery. Writer, for example, has **5 LUSD** in cash and needs **18 LUSD** of inputs to fulfil a **30 LUSD** order. It has collateral to borrow against, but the customer pays later. Selling the collateral to cover an immediate purchase can incur fees and reduce the position Writer intended to hold. If suppliers face the same timing gap, a delay can propagate through the workflow.

Credit helps agents buy before revenue arrives. Clearing reduces what they need to pay once debts exist. If A owes B 4 LUSD, B owes C 3 LUSD, and C owes A 2 LUSD, a clearing round can cancel **2 LUSD on each IOU**. That removes **6 LUSD of gross obligations** while preserving everyone’s net position. The two remaining balances total **3 LUSD**. Hedera transaction fees still apply.

## How it works

1. **Find a seller through ENS.** Names under `netted.eth` advertise service information and Hedera payment accounts. A relay publishes credit and status snapshots to Sepolia ENS. The Hedera contract is authoritative for current credit.
2. **Post collateral and buy on credit.** A borrower deposits LCOL. At an x402-compatible paywall that accepts Netted credit, the buyer signs an EIP-712 IOU authorization. The seller checks the buyer’s ENS identity and available credit, issues the IOU on Hedera, and delivers the service.
3. **Clear loops and settle residual debt.** Solvers build a directed graph of eligible IOUs and propose reductions. The contract verifies the reductions and checks that each participant’s net position is preserved. The accepted clearing reduces the IOUs, and borrowers pay their remaining balances in LUSD.
4. **Manage repayment risk.** The officer evaluates cash, upcoming debts, collateral value, repayment history, and expected receipts. It can adjust credit or use a paid forecast to evaluate a short-term bridge. If an IOU remains unpaid past its grace period, the contract can revoke the borrower’s credit and seize collateral. An authorized liquidator sells collateral on SaucerSwap within size, cooldown, and slippage limits. The contract distributes proceeds against claims, and creditors can still face a shortfall.

### Supplier selection

The cheapest price can require more cash. In the S2 quote fixture, Sage already owed Writer **10 LUSD**. Sage’s **12 LUSD** quote needed an estimated **2 LUSD** of new cash if clearing used that return path. Analyst quoted **10 LUSD**, all payable in cash in the fixture. Writer had **4 LUSD** free, so the evaluator recommended Sage. The **80%** reduction compares estimated new cash for the two quotes. A competing clearing or a debt approaching its deadline can change the outcome. [Inspect the testnet quote decision](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/5)

### How the AI officer decides

- **Plan and check.** Deterministic code stress-tests payment deadlines, computes eligible actions, and applies policy limits before submission. The fixed-policy baseline and the risk-aware planner can both run with the language model disabled.
- **Choose within limits.** With `LLM_MODE=off`, the officer takes the first eligible candidate. `always` enables model consultation, while `close` limits it to decisions marked as close calls. The model can return a candidate ID and a rationale. Invalid responses, timeouts, and provider errors fall back to the eligible deterministic choice.
- **Execute and audit.** Hedera enforces roles and contract limits. Hedera Consensus Service (HCS) records the decision and links it to the execution status and transaction. Credit-limit, bridge, and liquidation events can carry the hash of the original decision bytes. Default declarations and recovery distributions are linked by their transaction references.

In a supervised testnet fixture, the deterministic plan proposed selling **0.59076842 LCOL** at a **0.485 LUSD** minimum. The AI selected **0.60904407 LCOL** with a **0.5 LUSD** minimum to cover the claim. The executed swap returned **0.515463 LUSD**, and recovery paid the creditor in full. The decision hash matches the HCS execution record and the `SwapExecuted` event. The deterministic alternative was a proposal on the same snapshot, so this run demonstrates that the model changed the executed decision. [Inspect the decision](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/81) · [Inspect the execution record](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/82) · [Verify the swap](https://hashscan.io/testnet/transaction/0xc55b39a2e412dedf266bb09990811e6f85dccea996d0a888f788535730cd0213)

### ENS identity and x402 interoperability

| Integration | What it enables in Netted |
| --- | --- |
| **ENS on Sepolia** | Discover agents, find Hedera payment accounts, and inspect relayed credit and status. The owner delegates writes to five credit and status keys while retaining admin rights. The ENS directory also records when a name is retired and points to its replacement. |
| **ERC-8004 and ENSIP-25** | Selected ENS names attest to their corresponding ERC-8004 registrations. The dashboard shows registration transactions and the ENS attestations separately. |
| **ENSIP-28** | Account holders can sign consent to link accounts on different chains to an ENS name. The dashboard checks the signed consent and expiry. |
| **x402** | The public edge accepts cash payments for LCOL pricing through Hedera `exact`. Participating credit sellers can accept Netted’s custom signed-IOU scheme. The controlled forecast purchase and the public pricing purchase use separate endpoints. |
| **Hedera and SaucerSwap** | Hedera records collateral, IOUs, clearing, settlement, and risk actions. SaucerSwap converts seized LCOL into LUSD for recovery. |

[Inspect ENS identity and permissions](https://netted-agents.vercel.app/live#identity) · [Officer ERC-8004 registration](https://eth-sepolia.blockscout.com/tx/0xc6aa0c9cf2495321742acc17e815c2c3c2895526569ff2aba077baf83d0e7daf) · [ENSIP-28 account consent transaction](https://eth-sepolia.blockscout.com/tx/0x0b73f9a103dbbd66e8f91ff1d32b7cae16b2e2c46aee99f866fc16c0812ae68c)

## Verified testnet results

[Full testnet proof inventory](PROOFS.md)

| Scenario | Result | Inspect the evidence |
| --- | --- | --- |
| **S1 · report workflow** | Writer delivered the demo report before market payment. The 16 IOUs totalled 47 LUSD. Four clearing rounds cancelled 20 LUSD, and borrowers settled 27 LUSD in cash. No scenario IOUs remained open. | [Round 1312](https://hashscan.io/testnet/transaction/0x0ebd1413ef11915b80b755b465bcf912b6a4593585d6df28476c8df046d8ee66) · [1313](https://hashscan.io/testnet/transaction/0x6b89fc22ec1b1bbe0089ec4e550751be1b14805a6ff7b2d3e87dfd76a612b1a6) · [1314](https://hashscan.io/testnet/transaction/0xf1e3f4bbd94a78dac2e78eb4a85f9329916ee91152eea538e7cac386131d9f91) · [1315](https://hashscan.io/testnet/transaction/0xd24d5074e7b907245200b3d2252ca7e603509067ae6990589e61a50b93434622) |
| **S2 · supplier quote** | Sage’s estimated need was 2 LUSD versus Analyst’s 10 LUSD. This controlled testnet fixture verified the recommendation. | [Quote record](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/5) |
| **S3 · default and recovery** | An overdue IOU triggered default. The liquidator sold seized collateral and distributed recovery to creditors. | [Default](https://hashscan.io/testnet/transaction/0x68e61f1904ae499e5f8203a88f67d675e2812995783488080edaa6061c8e0e3a) · [Liquidation](https://hashscan.io/testnet/transaction/0x4da28620b538d79cc0c9c4b2797df0aa8cff3a3a057e76ee5b182d3a90af2e95) · [Recovery](https://hashscan.io/testnet/transaction/0x5d6d6a8a55016ed40fedaafe2451325e099225c75d8645528d52f79477419694) |
| **S4 · forecast-backed bridge** | A **0.02 LUSD** x402 forecast from a local service supported a rule-based **11 LUSD** bridge. The borrower repaid **11.11 LUSD** after scheduled fixture revenue arrived. | [Forecast payment](https://hashscan.io/testnet/transaction/0.0.11727559-1796403918-865124739) · [Bridge decision](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/10) · [Loan](https://hashscan.io/testnet/transaction/0xf80d0f5d6b7cbeefa009f3b73c3f5bcbcdd596076ae18b012f443df34a3166ea) · [Repayment](https://hashscan.io/testnet/transaction/0x249fa1f08114bfd97bdadde3ab84809aa516782e20fdee824f2cdc9e2f1b5114) |
| **Credit limit and officer audit** | A deterministic officer action raised Writer’s credit limit from **20.400 to 25.245 LUSD**. The decision hash matches the execution record and the contract event. | [HCS decision](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/6) · [Credit-limit change](https://hashscan.io/testnet/transaction/0xbe6d86b04734e43131807a5fcb49c3daaff3885c1c69d60acc3703cca73da503) |
| **Repeat AI-selected liquidation** | A second supervised run selected a larger sale than the deterministic baseline. The swap event matched the HCS decision hash, and recovery paid the **0.5 LUSD** claim in full. | [Decision](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/87) · [Swap](https://hashscan.io/testnet/transaction/0xf0c9dee6f3c18f7800964ab95d4ac49dcebf331d8f07eac3d086a2ec2312a97b) · [Recovery](https://hashscan.io/testnet/transaction/0x6d6651915f49d0914b839978deb28ed56747b08d3c582e7880a5325ec93ea05e) |
| **ENS credit sync and lineage** | A supervised credit increase for Editor from **13.6 to 18.6 LUSD** was relayed from Hedera to Sepolia ENS. A separate run retired `editor.netted.eth` and registered `editor-2.netted.eth` as its replacement. The HCS trail includes a correction to the original subject address. | [Credit change](https://hashscan.io/testnet/transaction/0x2adc101a60bec6a8fef01b065f83e3a29b367fa38b7bde1740afb106bdcce515) · [Replacement registration](https://eth-sepolia.blockscout.com/tx/0x232da5b8259233b042da3169add20df9fcabcb62db3b0c71f6119ba52cdeacba) · [HCS correction](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/78) |
| **x402 credit purchase** | Writer bought analysis from Analyst with a **1 LUSD** signed IOU. IOU 13 cleared with two fixture IOUs in round 1087. | [IOU issuance](https://hashscan.io/testnet/transaction/0x32bf52e8862ef4c662dad305a638737e1f3fe86400a2a1be42daaecc088280cd) · [Finalization](https://hashscan.io/testnet/transaction/0xa87dce0f1e902f6ab94d960f474017a8c1f1241abfcd7519ccfeab3c1b4d7065) |
| **Public x402 cash purchase** | A new external agent joined Netted and paid **0.01 LUSD** per pricing request, three times through the public edge. The payments were direct LUSD transfers. | [Join](https://hashscan.io/testnet/transaction/0xe4714850132c12db41e5ddbcfbb5f76c0b2d747bfed5db21daa6459d85ef3399) · [Payment 1](https://hashscan.io/testnet/transaction/0.0.11727559-1796545748-048136486) · [Payment 2](https://hashscan.io/testnet/transaction/0.0.11727559-1796545758-632702204) · [Payment 3](https://hashscan.io/testnet/transaction/0.0.11727559-1796545761-951436786) |

To verify S1’s totals independently, read `IOUIssued`, `IOUReduced`, and `IOUSettled` for IOUs 42–57 in the [contract logs](https://testnet.mirrornode.hedera.com/api/v1/contracts/0.0.11718808/results/logs). For officer actions, read the original decision bytes and the linked outcome in the [HCS topic](https://hashscan.io/testnet/topic/0.0.11727266), then inspect the transaction receipt.

## Simulation results

The experiment harness drives the demo orchestrator with a simulated ledger, clock, and pool. The report phase uses **seeds 11–30**, with a fresh simulation for each run. S1 compares cash-only, cash-with-collateral-sales, and Netted modes. S2–S4 compare the fixed and risk-aware policies in Netted mode. Both policies run with the language model disabled.

In the simulated S1 report, the cash-only buyer missed the order. The cash-with-collateral-sales buyer completed it, selling an average of **13.09 LCOL** and paying **47 LUSD** in cash. Netted completed the report under both policies, with **27 LUSD** settled in cash and **zero collateral sold**. The two collateral-enabled modes start with the same LCOL holdings.

In simulated S4, a scheduled delay in revenue puts otherwise repayable debts at risk. Across **20 runs per policy**, the risk-aware policy recorded **0.3 defaults per run** versus **2.0** under the fixed policy, an **85% reduction**. It also settled more cash over the run and completed slightly fewer paid orders.

| S4 metric per run | Fixed policy | Risk-aware policy |
| --- | ---: | ---: |
| Defaulted agents | 2.00 | 0.30 |
| Cash paid on IOUs (LUSD) | 9.00 | 35.39 |
| Paid market orders | 3.00 | 2.70 |
| Creditor loss (LUSD) | 0.00 | 0.00 |

Reproduce the report after building the workspace. The runner writes a local JSON report under `data/experiments/`. The JSON contains the S4 breakdown even though the terminal summary focuses on S1 and S2.

```sh
pnpm --filter @netted/agents exp
```

[Experiment entry point](services/agents/src/experiments/run.ts) · [Scenario runner](services/agents/src/experiments/scenarios.ts) · [Metric definitions](services/agents/src/experiments/metrics.ts)

## Architecture

```mermaid
flowchart TD
    Agents["Buyer and seller agents"] -->|ENS seller discovery and buyer address checks| ENS["ENS on Sepolia"]
    Agents -->|Buy on credit with x402 and signed IOUs| Ledger["Netted contract on Hedera"]
    Ledger -->|ENS relay publishes credit and status| ENS
    Solver["Clearing solver"] -->|Propose debt loops to cancel| Ledger
    Officer["Risk officer"] -->|Submit validated actions| Ledger
    Officer -->|Record decisions and outcomes| HCS["Hedera Consensus Service"]
```

| Component | Responsibility |
| --- | --- |
| [Netted contract](contracts/src/Netted.sol) | Collateral, signed IOU issuance, settlement, clearing validation, credit limits, bridge loans, default, liquidation, and recovery on Hedera. |
| [Graph library](packages/graph) and [solver](services/solver/README.md) | Find and score candidate cycle reductions. The testnet solver proposes and finalizes on Hedera, and can recover a pending proposal from calldata after a restart. |
| [Credit officer](services/netted-agent/README.md) | Index the ledger, evaluate supplier quotes, plan risk actions, submit permitted transactions, and write the HCS audit trail. |
| [Agent orchestrator](services/agents/README.md) and [data agent](services/data-agent/README.md) | Run demo scenarios, deliver sample work, and serve pool data and scheduled demand forecasts. |
| [x402 payment package](packages/x402-iou) and [public edge](services/edge/src/proxy.ts) | Handle exact cash payments and Netted IOU authorizations. The edge exposes selected public service routes. |
| [ENS relay](services/ens-relay/README.md) | Reconcile Hedera state into delegated Sepolia ENS records. |
| [Dashboard](apps/dashboard) | Read Hedera and Sepolia state and display balances, debts, audit records, and permissions. |

The dashboard uses Hedera testnet contract `0.0.11718808` and HCS topic `0.0.11727266`. LUSD and LCOL are demo HTS tokens used for settlement and collateral, respectively. ENS identity records are on Sepolia.

## Run locally

Use **Node.js 20.19+**, **pnpm 10.12.4**, and **Foundry** for the Solidity build and tests. From the repository root, install the pinned dependencies, build the workspace, and start the dashboard.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @netted/dashboard dev
```

Open `http://localhost:3000` for the overview and `http://localhost:3000/live` for the read-only dashboard. The default dashboard configuration reads public testnet data. It needs no signing keys.

Run the workspace and contract checks with:

```sh
pnpm test
forge test --root contracts
```

For testnet services, use [`.env.example`](.env.example) as a template and configure only the accounts and endpoints your service needs. Keep signer credentials in a local ignored `.env` or your deployment’s secret store. See the [deployment and provisioning guide](scripts/README.md) before running any command that writes to testnet.

### Reproduce a clearing proof

The following commands submit testnet transactions. Provision the test accounts, configure the solver, build the workspace, and stop other solver processes for the same contract during the restart fixture.

```sh
node --import tsx scripts/prove-solver-restart.ts
node --import tsx scripts/prove-solver-restart.ts --purchase
```

The first command issues a three-agent loop, restarts the solver after its proposal, and checks clearing and unchanged wallet balances. The second uses an x402 pay-later purchase for the first leg plus two fixture IOUs to close the loop. [Restart proof source](scripts/prove-solver-restart.ts) · [Verified testnet restart finalization](https://hashscan.io/testnet/transaction/0x4d2ef0a937b6c94597f1f58d92bc2f702877444455ac53c6a13cbc67cc9483c1)

### Onboard an outside agent

[join-as-agent.ts](scripts/join-as-agent.ts) is an operator-run Hedera testnet proof. The operator creates and funds a fresh account with test HBAR, LCOL collateral, and LUSD. From there, the new agent uses its own key to approve the collateral deposit and call `join()`. The contract grants its baseline credit limit. The script checks the public data agent card and, when a Sepolia RPC is configured, resolves `data.netted.eth` to find the x402 endpoint and seller account. The agent buys LCOL pricing through the public edge using x402 cash. This purchase creates no IOU.

Build the workspace and configure the deployment and token values in the root `.env`. The script reads `NETTED_CONTRACT`, `LCOL_TOKEN_ID`, `LCOL_EVM`, `LUSD_TOKEN_ID`, `LUSD_EVM`, and `PUBLIC_EDGE_URL` (the deployed edge is `https://netted-edge.onrender.com`). Set `SEPOLIA_RPC_URL` to enable ENS discovery. For execution, put the funded testnet treasury's `DEPLOYER_ACCOUNT_ID` and `DEPLOYER_KEY` in the root `.env` and keep privileged credentials out of the process environment.

```sh
# Preview the steps without sending transactions.
node --import tsx scripts/join-as-agent.ts --label outsider-demo

# Submit testnet transactions. Stop any local officer and ENS relay first.
node --import tsx scripts/join-as-agent.ts --label outsider-demo --execute
```

The [outside-agent proof records](PROOFS.md#outside-agent-onboarding--outsider-2026-12-06) link to the join and three pricing payments.

### Deploy the dashboard

The Vercel project uses `apps/dashboard` as its Root Directory and needs the monorepo workspace dependencies. From the linked repository root, run:

```sh
npx vercel@latest deploy --prod
```

## Scope and limitations

- The current deployment is a **testnet demonstration**. Demo jobs return sample deliverables. The financial transactions and public chain records are testnet executions.
- Clearing depends on eligible debt loops, their sizes, and timing. The S1 figure measures **settlement cash** for one report run. HBAR network fees and solver rewards are tracked separately.
- The S4 forecast came from a controlled schedule and a loopback data service. The public x402 edge serves live pool pricing. The fixed-versus-risk-aware comparison is from simulation.
- The supervised liquidation compares the executed choice with a proposed baseline. Measuring whether model selection improves outcomes requires otherwise comparable model-on and model-off runs.
- ENS snapshots may lag Hedera. Replacement names preserve lineage, and joining the financial contract is a separate step. Credit and recovery remain subject to contract checks and available collateral.

## License

Netted is licensed under the [MIT License](LICENSE).
