# data-agent

x402-paid market data and demand forecasts.

Run `pnpm dev` after building the workspace. The service listens on port 4002 and exposes `/health` and `/events`.

The paid routes use Hedera x402 `exact` with native LUSD. The `data` account in `AGENT_KEYS_FILE` pays the network fee and receives revenue. Associate the account with LUSD and fund its HBAR balance before serving purchases.

| Endpoint | Price |
|---|---|
| `GET /v1/lcol/price` | 0.01 LUSD |
| `GET /v1/forecast/:label` | 0.02 LUSD |
| `GET /v1/forecast` | 0.10 LUSD |

Set `LCOL_LUSD_PAIR`, `LCOL_EVM`, and `LUSD_TOKEN_ID` for pool data and payment. Forecasts use the orchestrator's private schedule endpoint and require `INTERNAL_SECRET`. The service acts as a simulated market-research provider. It adds seeded noise to both demand estimates and timing so the officer can compare policies under imperfect information.
