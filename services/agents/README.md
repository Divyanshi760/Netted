# agents

Demo economy, orchestration, and experiments.

Run `pnpm --filter @netted/agents start` after building. The service listens on port 4001. The default `AGENTS_BACKEND=sim` runs the catalog in memory. Set `AGENTS_BACKEND=testnet` to discover the live ENS fleet and use Hedera. Testnet mode needs the provisioned member and market keys, the Sepolia RPC, and the Netted agent quote service at `NETTED_AGENT_URL`. Paid service URLs use the ENS record, with `AGENTS_URL` as the local fallback.

`POST /order` accepts a market service such as `{"service":"report"}`. The seller checks its input plan, purchases the inputs, and delivers the job. The market pays 30 simulated or real seconds after delivery. `POST /scenario/start` accepts an ID, mode, policy, and optional seed. S1 and S2 have schedules. `POST /scenario/reset` rebuilds sim state. On testnet, settle open debts and drain market payments before using reset to reconcile cash with the treasury.

`GET /fleet`, `GET /state`, and `GET /events` expose the current fleet, jobs, balances, IOUs, and events. `/internal/schedule` uses `x-internal-secret`. `POST /shock/revenue` holds or releases a role's market payments. `POST /shock/price` moves the simulated arbitrage reference with `{"pct":-75}` and restores the baseline with `{"reset":true}`.

Sim supports cash, cash-sell, and Netted with either quote policy. Live agent purchases use `netted-iou`. Live pool arbitrage, the live cash payment path, and S3–S5 execution are separate follow-up work.

## Chain-free backend

`src/backends/sim/createSimulation.ts` creates a fresh clock, pool, fake accounts, and ledger from the shared fleet catalog. Advance the clock one simulated second at a time and call `sim.runClearingRound()` as the scenario advances. Signed IOUs use the shared EIP-712 types and are verified locally.

The simulator models Netted's economic state transitions with in-memory token balances and approvals. Network fees, token associations, and transaction submission are Hedera concerns. Run `pnpm --filter @netted/agents test` to exercise the simulator through the shared clearing vectors and contract boundary cases.

`src/experiments/runner.ts` accepts scenario functions and initializes a fresh simulation for each run. Its tuning phase uses seeds 1–10 and its reporting phase uses seeds 11–30. Cash modes run one cheapest-price baseline per seed. The runner can save summaries and individual runs under `data/experiments/`.

The orchestrator serves the privileged schedule on the separate loopback listener `AGENTS_INTERNAL_URL` (default `http://127.0.0.1:4006`). The data agent uses the same URL and `INTERNAL_SECRET`. The normal orchestrator listener has no `/internal/*` routes. Never proxy the internal listener. When deploying an ingress, reject the `/internal` path and its descendants under every public service prefix before forwarding or rewriting paths.
