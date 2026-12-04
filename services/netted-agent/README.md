# netted-agent

Indexes Netted contract events on Hedera and evaluates liquidity-aware quotes. A quote recommendation that differs from the cheapest affordable quote writes an audit decision to HCS when the topic is configured.

Run `pnpm start` after building the workspace. The service listens on port 4004 and exposes `GET /health`, `GET /state`, `GET /events`, and `POST /quotes/evaluate`. Quote prices are decimal-string LUSD base units. Set `CASH_RESERVE_LUSD` to configure the buyer cash reserve, which defaults to 1 LUSD.

The 15-second officer tick plans bridges first, then defaults, liquidation and recovery, then credit changes. The contract adapter simulates each call, estimates gas, and submits the transaction once. HCS receives the canonical decision before the chain call and an execution record afterward. `GET /decisions` exposes recent audit records.

Set `NETTED_AGENT_KEY`, `NETTED_AGENT_ACCOUNT_ID`, and `HCS_TOPIC_ID` to enable execution. `AGENT_PAUSED=true` keeps the officer paused at startup. `POST /policy`, `POST /pause`, and `POST /reset-limits` require the configured `INTERNAL_SECRET` in the `x-internal-secret` header. Resets observe the contract's permitted step size. Check `/health` before running a live scenario.

`LLM_MODE=always` consults the configured provider for actionable decisions, `close` limits it to close calls, and `off` uses deterministic selection. Configure `LLM_PROVIDER`, `LLM_MODEL`, and `LLM_API_KEY` for live arbitration. Sim runs use `off`. The model proposes among scored options. Most of the measured gain comes from the scoring.

The officer finds the data service through ENS and uses `DATA_BUDGET_PER_HOUR` for cash purchases. Both agents expose A2A 1.0 cards and JSON-RPC endpoints when `FEATURE_A2A=true`.

## Gemini rate-limit probe

On 2026-12-04 the configured Gemini project accepted three consecutive `complete()` requests for `gemini-3.5-flash-lite` within roughly 15 seconds. Each returned HTTP 200 without a rate-limit header. The replies failed the local choice schema, so the prompt now includes the required field names and values. Follow-up attempts hit a transient HTTP 503 and the client's eight-second timeout, leaving live validation of the revised prompt pending.

The observed burst was three accepted requests. The project's RPM, TPM, and daily ceilings remain unverified. Google publishes the active project limits in [AI Studio](https://aistudio.google.com/rate-limit).

With Gemini selected, an unset `LLM_MODEL` uses the probed model. On HTTP 429 the client respects `Retry-After` or waits 60 seconds before trying the provider again. During that interval, ticks continue through deterministic selection and record `llm: "fallback"`.

For a local testnet proof, set `DATA_AGENT_DEV_URL=http://127.0.0.1:4002/v1` only in the proof process. This changes the destination URL while ENS still supplies the seller's Hedera account. Leave `DATA_AGENT_DEV_URL` unset for recorded runs. Public service URLs and the development override are mutually exclusive, and the regular client uses the endpoint returned by `FleetDirectory.resolve("data")`.
