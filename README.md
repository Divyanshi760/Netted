# Netted

Netted is a testnet clearing network for collateral-backed IOUs between agents.

## Local setup

Use Node.js 20.19 or newer and the pnpm version pinned in `package.json`. Run `corepack enable pnpm` if Corepack is available and `pnpm` is missing. Install Foundry to build the Solidity workspace.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm build:contracts
```

The master project spec is `docs/netted.md`. Its numbered component specs cover the contract, solvers, agents, payments, ENS relay, and dashboard.

| Path | Role | Local port |
| --- | --- | --- |
| `contracts/`, `scripts/` | Foundry project and deployment tooling | |
| `packages/shared/` | Shared configuration, types, and HTTP service setup | |
| `packages/graph/`, `packages/x402-iou/` | Clearing strategies and x402 credit purchases | |
| `services/agents/` | Demo economy and orchestrator | 4001 |
| `services/data-agent/` | Market data and demand forecasts | 4002 |
| `services/solver/` | Solver A clears cycles on Hedera testnet | 4003 |
| `services/netted-agent/` | Hedera event index, liquidity-aware quotes, and HCS audit log | 4004 |
| `services/ens-relay/` | Sepolia ENS record sync | 4005 |
| `apps/dashboard/` | Next.js dashboard | 3000 |

After building, run `pnpm --filter @netted/solver start` with `NETTED_CONTRACT` and `SOLVER_A_KEY` configured to start Solver A. It reports its last round at `GET /state` and emits proposal and status events at `GET /events`. Run `pnpm --filter @netted/dashboard dev` to start the dashboard shell.

Services read the root `.env` when it exists. Add settings from `.env.example` as needed, and keep local keys in ignored files such as `.env` and `data/agents.json`.

In the demo economy, members buy and sell services on credit to exercise the credit, clearing, and settlement flow — that is what Netted demonstrates, not content generation. The service **deliverables themselves are stub strings** (e.g. `"<seller> delivered <service>"` in `services/agents/src/economy/jobs.ts`); the prices and recipes are in `services/agents/src/economy/catalog.ts`. The on-chain IOU issuance, clearing, and settlement are real.

## Testnet acceptance

With the demo accounts bootstrapped and the workspace built, run the restart test with any other solver process stopped. It issues three 1 LUSD IOUs, kills Solver A after its proposal, and starts a fresh process. The test requires the restarted solver to recover the winning reductions from calldata and finalize that round. It checks that each IOU is `Cleared` with zero remaining and compares every participant's LUSD balance before and after.

On Hedera testnet, restarted Solver A cleared **3 LUSD of debt with zero LUSD transferred between members** in round 1085. IOUs 10, 11, and 12 each ended `Cleared` with zero remaining. All three members held 2 LUSD before and 2 LUSD after. The clearing transactions used HBAR for network fees. [Proposal](https://hashscan.io/testnet/transaction/0xb1ac84abd2c9772fe0a0d57107db1fd6a80675a8b4391bc6cc432f2e952ffcf7) · [Finalization](https://hashscan.io/testnet/transaction/0x4d2ef0a937b6c94597f1f58d92bc2f702877444455ac53c6a13cbc67cc9483c1)

```sh
node --import tsx scripts/prove-solver-restart.ts
node --import tsx scripts/prove-solver-restart.ts --purchase
```

The second command makes one real x402 purchase on credit for the first leg and issues the other two IOUs as test setup. It discovers the analysis seller through `FleetDirectory` on Sepolia. The seller checks the buyer's ENS address and reads `netted.status` directly before issuing the IOU on Hedera. The test hosts the seller on loopback and uses the live ENS records for discovery and identity.

`writer.netted.eth` bought analysis on credit from `analyst.netted.eth`. The seller issued IOU 13 for 1 LUSD. It cleared with the two fixture IOUs in round 1087, and all three members' LUSD balances stayed at 2 LUSD. [Purchase IOU](https://hashscan.io/testnet/transaction/0x32bf52e8862ef4c662dad305a638737e1f3fe86400a2a1be42daaecc088280cd) · [Finalization](https://hashscan.io/testnet/transaction/0xa87dce0f1e902f6ab94d960f474017a8c1f1241abfcd7519ccfeab3c1b4d7065)

The standalone Hedera `exact` check uses `node --import tsx scripts/prove-hedera-exact.ts`. It verified a buyer-signed 0.01 LUSD transfer with the seller paying the network fee. The HTTP seller offers the credit scheme. [Exact transfer](https://hashscan.io/testnet/transaction/0.0.11724592-1796379962-249023129)

## Netted agent

Run `pnpm --filter @netted/netted-agent start` after building. `GET /state` exposes the indexed members, IOUs, rounds, and defaults. On restart, the agent replays contract logs from the Mirror Node and reads the current balances and status from Netted. During operation it follows the log cursor and emits new events at `GET /events`.

`POST /quotes/evaluate` accepts `buyer`, `dueSeconds`, and `candidates` with `seller` and `price` in LUSD base units. For each quote it returns new cash needed, liquidity-adjusted cost, and an example loop when one exists. The cash estimate assumes the next clearing uses that loop. An existing competing cycle or an IOU approaching its deadline can change what clears.

The S2 fixture chooses `sage` when `writer` has 4 LUSD free. The 12 LUSD quote needs 2 LUSD in new cash and has a liquidity-adjusted cost of 12.02 LUSD. The 10 LUSD quote needs 10 LUSD in new cash and has a liquidity-adjusted cost of 13.04 LUSD. With 20 LUSD cash, `writer` chooses the cheaper quote. The live restart check, `node --import tsx scripts/prove-indexer-quotes.ts`, uses smaller quotes within the testnet members' current credit limits. After a restart it recovered the return-path IOU and recommended the quote that needed 0.5 LUSD in new cash instead of 2.5 LUSD. [Quote audit](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/2)

On testnet, topic `0.0.11727266` has the Netted agent's public key as its submit key. `node --import tsx scripts/create-topic.ts` provisions the topic if needed and posts a test message. The first message was read back successfully from the Mirror Node. [Audit topic](https://hashscan.io/testnet/topic/0.0.11727266) · [Test message](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/1)

### How the Netted agent decides

The officer uses the current IOU ledger, cash balances, collateral, and pool reserves to plan actions. It stress-tests payment deadlines, computes candidate amounts and slippage limits, and filters candidates against contract caps. An eligible liquidation can offer the nominal claim-covering sale, a smaller sale that preserves more collateral, and a sale sized to cover the claim even at the permitted slippage.

With `LLM_MODE=off`, the officer takes the first remaining candidate. With `always`, the officer offers the eligible alternatives to the model. With `close`, it consults the model only when the planner marks a close call. The model returns a candidate ID and a rationale, and the officer checks the ID against the offered list. An invalid response, timeout, or provider error falls back to the first candidate. The officer submits a decision to HCS and links the execution to its hash. The contract enforces its own limits.

The simulation experiments compare the risk-aware planner with fixed rules and run with the LLM disabled. The supervised liquidation compares Gemini and that same risk-aware planner on one testnet snapshot. It submits a swap only when Gemini picks a different executable size and the decision has reached HCS consensus. A single swap demonstrates model influence. Measuring outcome improvements would require repeated model-on and model-off scenarios. [Supervised proof commands](scripts/README.md#model-influence-on-a-testnet-liquidation)

On December 5, 2026, the deterministic planner would sell **0.59076842 LCOL** with a **0.485 LUSD** minimum against a **0.5 LUSD** claim. Gemini selected **0.60904407 LCOL** with a **0.5 LUSD** minimum. The testnet swap sold the selected amount for **0.515463 LUSD**. The mirrored HCS decision bytes hash to the same value in the execution record and the contract's `SwapExecuted` event. [Decision](https://hashscan.io/testnet/topic/0.0.11727266/message/81) · [Execution](https://hashscan.io/testnet/topic/0.0.11727266/message/82) · [Swap](https://hashscan.io/testnet/transaction/0xc55b39a2e412dedf266bb09990811e6f85dccea996d0a888f788535730cd0213)

## Hedera HTS calls

In the agent and deployment scripts, pass an explicit gas limit for first-touch
HTS writes such as contract association and the first ERC-20 approval. Use the
estimate for that call plus 20%, rounded up. The testnet spike measured 730,074
gas for association and 727,020 for the first approval. The later transfers
used about 42,000 gas each.

After confirming HTS token creation, wait 10 seconds before the first contract
call that uses the token. On a confirmed `INVALID_TOKEN_ID` (HTS code 167),
wait another 10 seconds and retry once. Surface the error if the retry fails.
Check the receipt before retrying a submission with an unknown outcome. Mirror
indexing lag is a possible explanation for the spike's initial error.
