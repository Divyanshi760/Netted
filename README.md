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
| `packages/graph/`, `packages/x402-iou/` | Clearing graph types and payment protocol identifiers | |
| `services/agents/` | Demo economy and orchestrator | 4001 |
| `services/data-agent/` | Market data and demand forecasts | 4002 |
| `services/solver/` | Clearing solver processes A and B | 4003, 4013 |
| `services/netted-agent/` | Credit decisions, quotes, and HCS audit log | 4004 |
| `services/ens-relay/` | Sepolia ENS record sync | 4005 |
| `apps/dashboard/` | Next.js dashboard | 3000 |

After building, run `pnpm --filter @netted/agents dev` to start the agents service or `pnpm --filter @netted/dashboard dev` to start the dashboard. Each service exposes `GET /health` and an SSE heartbeat at `GET /events`. Run `SOLVER_NAME=solver-b pnpm --filter @netted/solver dev` for Solver B. The dashboard starts with an empty state until the chain and services are connected.

Services read the root `.env` when it exists. Add settings from `.env.example` as needed, and keep local keys in ignored files such as `.env` and `data/agents.json`.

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
