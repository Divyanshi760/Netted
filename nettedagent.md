# Netted agent (spec 03) — build plan

Grounded implementation plan for the Netted agent. Read `docs/03-netted-agent.md` (authoritative), plus `docs/02-clearing-solvers.md` §9 (stress test), `docs/01-netted-contract.md` §6–8 (params, officer functions, events), `docs/04-demo-agents.md` §6/§9/§10 (scenarios, sim backend, metrics), `docs/06-data-agent.md`, and `docs/netted.md` §7 (conventions). This file records *how* each layer is built on the code that already exists; it is a plan, not a spec — if it disagrees with `docs/03`, the spec wins.

**Design rule (non-negotiable): "the model proposes, code disposes."** Deterministic code computes every number, generates candidate actions, and enforces guardrails. The LLM only picks one already-valid candidate and writes the explanation. Any invalid/unparseable/timed-out LLM output falls back to the deterministic choice. The contract enforces the same guardrails on-chain.

---

## 0. Ground truth (veified against the current repo, 2026-12-04)

**Already built — reuse, do not reimplement:**
- `services/netted-agent/src/indexer.ts` — mirror-node log poller + `contractReader` projection. Exposes `indexer.state` as `Projection = { members, ious, rounds, defaults, indexedThrough }`, `indexer.lastPoll`, `indexer.updating`, `indexer.run()`. `members[i]` = `{ address, status (0-4 number), joinedAt, deposit, creditLimit, outstanding, settledVolume }`; `ious[i]` = raw contract IOU struct (`state` is a 0-6 number, amounts are bigint). `contractReader` already **block-pins** reads (skew-safe). The service wraps its viem client in `withRpcRetry`.
- `services/netted-agent/src/quotes.ts` — `evaluateQuotes(quote, Projection, {nowSec, roundEndSec, safetySec, balance, availableCredit, reserve, policy})`. This IS decision 7.2; leave it as-is. It already applies `bestClearing` before `newCashNeeded`.
- `services/netted-agent/src/audit.ts` — `createAudit(account, key, topic)` → `async (message) => { topic, sequence, transaction }`. **Enforces the <1000-byte single-chunk limit** (throws otherwise). HCS submit key is `NETTED_AGENT_KEY`.
- `services/netted-agent/src/index.ts` — Hono service: `/health`, `/state`, `/ledger`, `/events` (SSE), `POST /quotes/evaluate`. Starts `indexer.run()`. The tick loop and the new routes attach here **without disturbing** the indexer/quote paths.
- `@netted/graph`: `buildGraph`, `bestClearing`, `greedyLong/Short`, `newCashNeeded`, `validateClearing`. These exist and are tested.
- `services/agents/src/backends/sim/simLoop.ts` (`SimLoop`) — a full in-memory contract with **every officer method already implemented**: `setCreditLimit(caller,member,newLimit,reasonHash)`, `setStatus(caller,member,status,reasonHash)`, `bridgeLoan(caller,member,principal,durationSec,reasonHash)`, `declareDefault(iouId)`, `liquidationSwap(caller,member,lcolIn,minLusdOut,deadline,reasonHash)`, `distributeRecovery(caller,member)`, `writeOff(id)`, `quoteOut`, `collateralValue`, `availableCredit`, `params`. The sim `ExecutionAdapter` wraps these.

**Implemented in this pass:**
- `packages/graph/src/stress.ts` exports the time-aware stress test, deficit sizing, default indicator, cascade comparison, and bridge effect.
- `services/netted-agent/src/` builds snapshots from the existing indexer, plans guarded actions, applies `LLM_MODE`, and runs the same tick through chain and sim execution adapters. The HCS payload is trimmed before hashing and submitted before officer execution.
- `services/data-agent/src/` serves sampled market data and forecasts behind Hedera x402 `exact`. The officer discovers the provider through ENS and caches purchases against its hourly budget.
- Read-only testnet verification confirmed both roles and 98.31404248 HBAR. The live credit-limit proof verified officer execution and HCS consensus receipts. The loopback S4 testnet fixture verified a native x402 forecast purchase, a bridge, and its repayment. The remaining officer actions need signed end-to-end tests. The S4 sim verified an 11 LUSD bridge with its paired decision and execution records.

**Verified contract facts (from the ABI) the exec/guardrail layers depend on:**
- Officer fns + `reasonHash` params: `setCreditLimit(address,uint256,bytes32)`, `setStatus(address,uint8,bytes32)`, `bridgeLoan(address,uint256 principal,uint64 durationSec,bytes32)→uint256`, `liquidationSwap(address,uint256 lcolIn,uint256 minLusdOut,uint64 deadline,bytes32)`, `declareDefault(uint256)`, `distributeRecovery(address)`, `writeOff(uint256)`.
- Events carrying `reasonHash`: `CreditLimitSet(member,oldLimit,newLimit,reasonHash)`, `StatusChanged(member,status,reasonHash)`, `BridgeLoanIssued(member,iouId,principal,dueAt,reasonHash)`, `SwapExecuted(member,kind,lcolIn,lusdOut,reasonHash)`. `DefaultDeclared`/`RecoveryDistributed` carry **no** reasonHash — linked to the decision only via the exec message's `tx`.
- `params()` tuple order (indices): `0 baseLtvBps, 1 maxLtvBps, 2 maintenanceLtvBps, 3 maxStepUpBps, 4 minStepUp, 5 maxBridgeLoan, 6 maxBridgePerMember, 7 bridgeFeeBps, 8 maxBridgeDuration, 9 bridgeLtvBps, 10 solverRewardPerRound, 11 minScoreForReward, 12 maxChunkBps, 13 liquidationCooldown, 14 maxSlippageBps, 15 minIOUAmount, 16 maxOpenPerDebtor, 17 clearSafetySec`.
- The Netted agent account (`NETTED_AGENT_KEY` → `0x1E82…`) holds `OFFICER_ROLE` + `LIQUIDATOR_ROLE` on the deployed contract and is funded with HBAR. The agents testnet backend has **no** officer writes, so the agent owns its exec layer.
- `CASH_RESERVE_LUSD` (default 1 LUSD), `LLM_PROVIDER/LLM_MODEL/LLM_API_KEY`, `AGENT_PAUSED`, `DATA_BUDGET_PER_HOUR` already exist in `packages/shared/src/config.ts`. `LLM_MODE = always|close|off` defaults to `always` (§3.6). `NETTED_AGENT_ACCOUNT_ID` and `HCS_TOPIC_ID` gate `createAudit`.

---

## 1. File layout

```
packages/graph/
  src/stress.ts            runStress, peakDeficit, pDefault, cascade, bridgeEffect
  test/stress.test.ts      liquidity, recovery, and S4 bridge regressions

services/netted-agent/src/
  config.ts                tick interval and contract parameter tuple
  state/snapshot.ts        chain snapshot reader and shared sim projection
  features/member.ts       member credit features
  features/market.ts       pool reserves, market history, quote and impact calculations
  policies/candidates.ts   action candidates shared by policy planners
  policies/guardrails.ts   contract and policy bounds for credit, bridges and liquidation
  policies/fixed.ts        fixed-rule baseline
  policies/ai.ts           schedules bridge, default and credit decisions
  policies/bridge.ts       repayment sources, maturity, sizing and expected loss
  data/dataAgentClient.ts ENS discovery and budgeted x402 data purchases
  policies/decide.ts       tick lifecycle, arbitration, audit and execution
  llm/client.ts            provider transport, retry, timeout and usage counters
  llm/prompts.ts           system prompt and per-decision message construction
  llm/schema.ts            validated candidate choice
  exec/adapter.ts          execution and HCS interfaces
  exec/chain.ts            Hedera officer writes
  exec/sim.ts              SimLoop execution and audit adapters
  hcs/log.ts               canonical JSON, decision and execution messages, reasonHash
  policy.ts                public policy entry
  index.ts                 service and tick routes
  indexer.ts, quotes.ts, audit.ts
  data-client.ts, economy-events.ts

services/data-agent/src/
  index.ts                 HTTP, SSE and x402 paywall
  sampler.ts               pool reserve polling and sample history
  volatility.ts            market data product
  forecast.ts              schedule reader and forecast products
  pricing.ts               native LUSD prices in base units
```

Consumers import `runTick` and its controller from `@netted/netted-agent/policy` and the simulation adapters from `@netted/netted-agent/sim`. The existing `./tick` and `./snapshot` subpaths resolve to the moved modules. Pure forecast and volatility calculations live in `packages/shared` so the data service and simulations use the same model.

---

## 2. Build order and pacing

**Tonight — steps 1→3, stop ~02:00 even if fresh. Commit + stop services before stopping.**

1. **Skeleton.** `exec/adapter.ts` + `exec/chain.ts` + `hcs/log.ts` + `llm/*` (with `LLM_MODE`) + `policies/guardrails.ts` + `state/snapshot.ts` + `features/member.ts`/`market.ts` (the non-stress features). Probe the LLM provider's rate limits immediately (a few back-to-back `complete()` calls) and record the limit; the agent must still run fully when the LLM is unavailable (the fallback path), so a quota problem degrades to `llm:"fallback"` rather than failing.
   The 2026-12-04 Gemini probe accepted three consecutive requests without exposing the project quota. The officer test verifies that HTTP 429 and the cooldown still execute and audit the deterministic action. See the [service README](services/netted-agent/README.md#gemini-rate-limit-probe) for the response-validation and provider results.
2. **Fixed baseline (`policies/fixed.ts`) first.** Deterministic, no stress, no LLM — the quickest way to an agent that *acts and logs* through the exec layer and HCS logger. It also exercises the whole decision pipeline (`policies/decide.ts`).
   Verified in S4 simulation through the shared decision pipeline and audit adapter. The fixed officer declared two defaults, sold the maximum permitted chunks, and distributed recovery after the seized balances reached zero. Each action produced a decision and execution record with the same `reasonHash`.
3. **One credit-limit change, live.** Run the 7.1 credit decision (deterministic core — needs only `ltv`, `loopShare`, `repayScore`; no stress) on a seasoned member, execute `setCreditLimit` on testnet, log the HCS decision then the exec, and **verify the `CreditLimitSet` event's `reasonHash` equals the decision's**. Save the HashScan tx link and the HCS topic/sequence. This is the Hedera qualification's first end-to-end proof.
   **Verified 2026-12-04.** Writer moved from 20.400 to 25.245 LUSD. HCS topic `0.0.11727266` sequences 6 and 7 contain the decision and execution. The decision bytes match the on-chain event hash. See the [deployment handoff](HANDOFF.md#live-netted-credit-limit-proof-2026-12-04).

**Tomorrow — steps 4→5.**

4. **Data agent (spec 06)** then **bridge loans (7.4)** for S4. Bridge is the clearest DeFi action: build `stress.ts` first (needed by `bridgeEffect`/`peakDeficit`), wire `data/dataAgentClient.ts`, then the bridge decision.
   **Verified in S4 simulation.** The paid forecast supports an 11 LUSD bridge. The senior IOU repays 11.11 LUSD in full, the paired audit messages match the bridge event hash, and neither Render nor Quant defaults. Planner tests cover early requests, free estimates, overdue debt, and insufficient fund reserve. The [loopback testnet proof](HANDOFF.md#loopback-s4-testnet-proof) verifies the native x402 forecast purchase, 11 LUSD bridge, and 11.11 LUSD repayment. Recorded runs require the deployed data URL from ENS and use no development override.
5. **Defaults + chunked liquidation swaps + recovery (7.5)** for S3, plus the kill switch end-to-end.

Everything ends against the **§17 acceptance checklist**, above all: *every on-chain action has a matching HCS decision and an exec message, and the on-chain event carries the same reasonHash.*

---

## 3. Layer-by-layer

### 3.1 Stress module — `packages/graph/src/stress.ts` (02 §9) [prereq for 7.1 risk + 7.4]

Pure, `bigint`-only, deterministic. Implements the time-bucket forward walk from 02 §9.2 exactly (pay each debt only with cash arrived by its deadline; a defaulted member pays nobody until its recovery arrives `recoveryDelaySec` later; pro-rata recovery guarded for `total==0`). Inputs are `StressInput` (02 §9.1) built by the snapshot from open IOUs (after `bestClearing` applied), each member's `liquid` (cash − reserve, floored 0) and `collateralValue`, and `external` inflows (forecast if bought, else recent-average). Helpers:
- `runStress(input)` → `{ defaults, firstShortfall, lossByCreditor, minBalance }`.
- `peakDeficit(state, member, untilSec)` → bridge size = −(most negative balance) with `noDefault={member}`. (S4: render owes 3×4 with 1 liquid ⇒ 11, not the 3 at the first deadline.)
- `pDefault(state, member)` → `0|1`, one deterministic run.
- `cascade(state, member)` → `{ members, loss }` comparing `forceDefault` vs `rescued`.
- `bridgeEffect(state, member, amount, dueAt)` → `{ pDefaultBefore, pDefaultAfter, cascadeAvoided, repaid }`; horizon ≥ `dueAt + grace + recoveryDelay − now`.

Tests = the 02 §9.4 worked check (`cascade(render)=[quant]`, `peakDeficit=11`, `bridgeEffect` repaid with forecast / not repaid without), the chain A→B→C late-payment case, a member whose receivables arrive in time never defaults, no divide-by-zero with no junior claims. Export all from `packages/graph/src/index.ts`.

### 3.2 Snapshot — `state/snapshot.ts` (§5)

`buildSnapshot(deps)` runs once per tick and returns a `Snapshot` that everything downstream is a pure function of:
- From `indexer.state` (no re-paging): members, open+recently-closed IOUs, rounds, defaults. Normalize numeric enums (`status` 0-4 → `MemberStatus`, `state` 0-6 → `IOUState`).
- Contract reads (via the retrying client, batched): `params()`, `collateralPrice()`, `defaultFund()`, `currentRoundId()`, `roundWindow()`; per-member LUSD `balanceOf` on `LUSD_EVM` (or mirror `/accounts/{id}/tokens`).
- `graph = buildGraph(open non-senior IOUs, nowSec, {roundEndSec, safetySec: params[17]})`.
- `forecasts`: from the data agent when available, else recent outside-revenue average + on-chain receivables (06 fallback). **Never read the orchestrator schedule** (03 §4.1).
- Price history ring buffer (kept across ticks) for `vol5m`.

### 3.3 Features — `features/member.ts`, `features/market.ts` (§6)

Pure functions over the snapshot, money as `bigint`, ratios as numbers in [0,1]:
`collateralValue` (contract view), `ltv` (=outstanding/collateralValue, 1 if cv 0), `cash`, `duesNext(h)` (h=120,300), `inflowsNext(h)` (receivables×0.9 + forecast), `projectedShortfall(h)` (quick screen), `loopShare` (fraction of outstanding that `bestClearing` on the snapshot graph cancels; **0.5 if no debt**), `repayScore` (`(settled+10)/(settled+defaulted+20)`; `defaultedVolume` summed by the indexer from `DefaultDeclared`), `firstShortfall`/`pDefault`/`cascadeSize`/`cascadeLoss` (from `stress.ts`), `ageSec`. Run `runStress` once per tick; run `pDefault`/`cascade` only for members with a `firstShortfall` or `ltv` > 50% of maintenance (everyone else `pDefault=0`, `cascade=none`). Market: `spot`, `vol5m` (std dev of 5-min log returns), `depth` (LUSD reserve), `impact(x)` (constant-product).

### 3.4 Guardrails — `policies/guardrails.ts` (§10)

Mirror every contract cap using `params()` by the verified indices: max-LTV (`newLimit ≤ cv·params[1]/1e4`), step-up (`Δ ≤ max(old·params[3]/1e4, params[4])`), bridge caps (`params[5]`, `params[6]`), bridge LTV (`outstanding+principal+fee ≤ cv·params[9]/1e4`), bridge duration (`≤ params[8]`), chunk (`≤ seizedAtDefault·params[12]/1e4`), cooldown (`params[13]`), slippage (`minOut ≥ quoteOut·(1e4−params[14])/1e4`). Plus off-chain-only caps: max 1 bridge/tick, ≤30%/hr of the fund lent, ≥50-LUSD fund reserve after a loan, ≤1 credit change/member/min, and the **kill switch** `AGENT_PAUSED` (stops all writes, keeps logging). `filterCandidates(candidates, snapshot)` removes any failing candidate **before** the LLM sees it. If an on-chain call still reverts, decode the custom error, log `status:"rejected_onchain"`, and don't retry in the same tick.

### 3.5 HCS logger — `hcs/log.ts` (§11) — the correctness core

`canonicalJson(obj)` = `JSON.stringify` with recursively sorted keys, no whitespace, bigints→decimal strings. Flow per decision (in this exact order):
1. Build the decision message (`{v:1,type:"decision",id,ts,kind,policy,subject,inputs,chosen,alternatives,reason,llm}`), where `llm ∈ {"ok","fallback","none"}` (§3.6) and the model id travels alongside when `ok`.
2. **Trim to fit <1000 bytes** (drop `alternatives`, then trim `inputs` to 4 keys, then cut `reason` to 160 chars) — 11.4.
3. `reasonHash = keccak256(utf8(canonicalJson(finalMessage)))` over the **trimmed** message that will actually be submitted.
4. Submit the decision via `createAudit` → get `{sequence}`; emit `hcs.logged`.
5. Execute the contract call passing `reasonHash` (for fns that take it).
6. Submit the exec message `{v:1,type:"exec",decisionId,reasonHash,status,tx,error?}`; emit `hcs.logged`.

Because the same trimmed object is hashed and submitted, and the same `reasonHash` is handed to the contract, the decoded `CreditLimitSet/StatusChanged/BridgeLoanIssued/SwapExecuted` event carries a matching hash. A unit test re-derives the hash from the HCS message and asserts equality with the contract event (§16, §17). For `declareDefault`/`distributeRecovery` (no reasonHash param), the link is the exec message's `tx`. Do **not** await the HCS receipt before a time-critical chain write (03 §19) — submit, then send; reconcile status in the exec message.

### 3.6 LLM wrapper — `llm/{client,prompts,schema}.ts` (§9)

`complete({system,user,json:true}): Promise<string>` with `LLM_PROVIDER` (gemini/groq/openrouter/ollama), temperature 0.2, **8 s timeout**, small retry. `schema.ts`: `Choice = z.object({ candidateId, reason: z.string().max(240), confidence: z.enum(["low","medium","high"]) })`. `prompts.ts`: the system prompt verbatim from 9.2; user = `{decision, member, features, market, candidates}` with bigints as human strings plus raw base units.

**`LLM_MODE = always | close | off`** (new config, default `always`) controls *when* the model is consulted — it never controls *what* it may do (amounts and validity stay in code: "the model proposes, code disposes"):
- `always` — **testnet / recorded runs.** For every decision that will execute an action (≥1 valid candidate after guardrails, including a single forced one), the LLM arbitrates among the valid candidates and authors the reason, so the demo's handful of on-chain decisions are genuinely model-made. Cost is negligible at this volume. `llm:"ok"`.
- `close` — spec §9.1 behaviour: call only on close calls (bridge: top two within 25% expected loss; credit/liquidation: an input within 10% of its threshold); otherwise deterministic choice + template reason (`llm:"none"`).
- `off` — **sim experiments.** Never call; deterministic top candidate + template reason (`llm:"none"`), so sweeps stay fast, free, and deterministic.

The live testnet service runs `always` (set in its `.env`); the experiment runner passes `off` explicitly regardless of env. Pure `keep`/`noop` decisions that execute nothing are not logged and need no call in any mode. **Fallback is unconditional:** on parse failure / unknown id / timeout / provider / quota error → deterministic top candidate + template reason, `llm:"fallback"`, so a quota hiccup can never break a run. Probe the provider's rate limit tonight and record it in the README.

### 3.7 Execution layer — `exec/adapter.ts`, `exec/chain.ts`, `exec/sim.ts` (§13)

```ts
interface ExecutionAdapter {
  setCreditLimit(m, limit, reasonHash): Promise<TxRef>;
  setStatus(m, s, reasonHash): Promise<TxRef>;
  bridgeLoan(m, principal, durationSec, reasonHash): Promise<{tx: TxRef; iouId: bigint}>;
  declareDefault(iouId): Promise<TxRef>;
  liquidationSwap(m, lcolIn, minOut, deadline, reasonHash): Promise<TxRef>;
  distributeRecovery(m): Promise<TxRef>;
  writeOff(iouId): Promise<TxRef>;
}
```
`TestnetExecution` — viem wallet client signed by `NETTED_AGENT_KEY`; **estimate gas, add 20%, set an explicit limit** (never huge); read `collateralPrice` once per bridge; wait for the receipt and surface the decoded custom error on revert. Reads use the retrying public client; the wallet (writes) is never retried. `SimExecution` — calls the `SimLoop` officer methods with `caller = officer.evm`; lives in `exec/sim.ts`, exported via `@netted/netted-agent/sim`, imported by `services/agents` experiments (04 §9.2). `HcsAdapter` likewise: testnet → `createAudit`; sim → append JSONL. The policy code imports neither viem nor the Hedera SDK directly — only these adapters (03 §13).

### 3.8 Decision pipeline — `policies/decide.ts`

One function per decision kind shares: `generate candidates → filter by guardrails → choose (deterministic rule, LLM only on close calls) → log decision → execute via adapter → log exec`. Time-critical order each tick (03 §7): 7.4 bridges, then 7.5 defaults/liquidation/recovery, then 7.1 credit. Quotes (7.2) stay the synchronous `/quotes/evaluate` path, outside the tick.

### 3.9 Fixed baseline — `policies/fixed.ts` (§8) [step 2]

Same snapshot + exec + logger, no stress, no LLM: credit limit stays at `baseLtvBps` (never changed); quotes cheapest (already the `policy:"fixed"` branch in `evaluateQuotes`); never bridge; declare defaults promptly (same as AI); liquidation sells the max chunk every cooldown, no waiting; recovery distributed when `seized==0`. This is the comparison baseline and the quickest acting+logging path.

### 3.10 Credit limits — `policies/ai.ts` 7.1 [step 3 tonight]

Deterministic target from 7.1 (`riskScore` from ltv/loopShare/repayScore/cascadeSize; `target = cv·targetLtvBps/1e4` floored at 1500 bps; base-clamped when not seasoned / no risk signal; 10% hysteresis). For a **no-risk, seasoned** member this needs only ltv/loopShare/repayScore — **no stress** — so step 3 ships before `stress.ts`. Candidates: `keep`, `raise to min(target, old+step)`, `cut to target`, `cut hard to outstanding` (uncovered shortfall only). Deterministic rule is the default; LLM only arbitrates when two candidates are within 10% of a threshold. Execute `setCreditLimit(member, newLimit, reasonHash)`.

### 3.11 Bridge loans — `policies/ai.ts` 7.4 [step 4, needs stress + data agent]

Trigger: a `firstShortfall` with the first affected IOU within `bridgeLeadSec`=120 s. Repayment-source-first (bought forecast or receivables from `pDefault=0` members ≥ principal+fee) else no candidate. Collateral cap (`params[9]`). Compare worlds with `bridgeEffect`/`peakDeficit`/`defaultCost`; drop if `!repaid` or `benefit≤0` or caps fail. Candidates `bridge(L,dueAt)` / `mark_at_risk` / `noop`; LLM only when the top two are within 25%. Execute `bridgeLoan(member, L, durationSec=dueAt−now, reasonHash)`. S4 check: render `L=11`, bridge at t≈195, repaid by the t≈480 forecast inflow.

### 3.12 Defaults, liquidation, recovery — `policies/ai.ts` 7.5 [step 5]

`declareDefault(iouId)` for any open IOU past `dueAt+grace`. Per `InDefault` member each tick: `needed = max(0, claims − recoveryPot)`; `chunk = largest x ≤ min(maxChunk, seized, lcol-to-raise-needed)` with `impact(x) ≤ 150 bps`; cooldown/slippage respected; `wait` candidate only when `vol5m` high and price falling (≤3 in a row). `distributeRecovery` when `recoveryPot ≥ claims` or `seized==0`; `writeOff` leftovers once the debtor exits. Fixed policy sells everything at max chunk. Both log decision+exec; the default/recovery link is the exec `tx`.

### 3.13 Tick loop + HTTP — `index.ts` (§12)

Add a 15 s (`decision tick`, config) loop alongside the existing indexer: build snapshot → run the selected policy's pipeline → emit `decision.made`/`hcs.logged`. New routes: `GET /decisions?limit=50`, `POST /policy {policy}`, `POST /pause {paused}`, plus `/.well-known/agent-card.json` and `/a2a` (Tier 2, flagged off). `AGENT_PAUSED` or `/pause` stops writes but keeps logging. The indexer, `/state`, `/ledger`, `/events`, `/quotes/evaluate` are untouched.

### 3.14 Sim integration — `services/agents` (04 §9.2, 13)

`services/agents` imports the policy entry (`@netted/netted-agent/policy`) and drives it with `SimExecution` + the sim `HcsAdapter` each simulated round (LLM off). The S2 conformance check (same decisions sim vs testnet) and the S3/S4 experiment runs reuse the sim backend. The experiment harness built this session extends naturally to S3/S4 once bridge/default land.

---

## 4. Data agent (spec 06) [tomorrow, before bridge]

Build the real `services/data-agent/src`: 5 s pool sampler + 30-min history, `volatility.ts` (log-return std + EWMA), `forecast.ts` (reads the orchestrator `/internal/schedule` with `INTERNAL_SECRET`, adds ±15% seeded noise, 10% miss chance), `pricing.ts`, and the paid endpoints behind `nettedPaywall({accept:["exact"]})` from `@netted/x402-iou` (cash only, data agent as its own fee payer). The Netted agent's `data/dataAgentClient.ts` discovers it via ENS (`FleetDirectory.resolve("data")`), pays with `payAndFetch` `prefer:["exact"]`, budget `DATA_BUDGET_PER_HOUR`, caches 60 s, falls back to on-chain receivables + recent average when down. Without it there is no bridge repayment source the agent can see (why S4 depends on it).

---

## 5. Tests and acceptance

- `stress.test.ts`: the 02 §9.4 worked checks + chain/no-divide-by-zero cases.
- Features: known-snapshot answers (ltv, shortfall, loopShare, repayScore); new member → loopShare 0.5, repayScore 0.5, target ≥ base.
- Quote formula: the two S2 checks (already green in `quotes.test.ts`).
- Credit/bridge/liquidation decisions: the S3/S4 worked numbers; guardrail-violating candidates never appear; bridge dropped without a bought forecast.
- LLM layer: mocked provider returning invalid JSON / unknown id / timeout all fall back.
- **reasonHash parity** (the headline §17 item): re-derive the hash from the HCS decision message and assert it equals the on-chain event's `reasonHash` for `setCreditLimit`, `setStatus`, `bridgeLoan`, `liquidationSwap`.
- Kill switch: `AGENT_PAUSED=true` ⇒ no writes, logging continues.

**§17 acceptance (target):** indexer rebroadcasts events <5 s (done); `/quotes/evaluate` recommends sage with newCash 2 (done); at least one of each officer action executed on testnet with HCS logs; **every on-chain action has a matching HCS decision + exec, and the event's reasonHash equals the decision's**; fixed and AI run the same scenarios; kill switch works.

---

## 6. Risks / gotchas (grounded)

- **Build order of `exports` + source.** When adding `./policy` / `./sim` subpaths to `netted-agent/package.json`, commit the `.ts` source in the same commit, or `pnpm -r build` fails in CI (this bit us twice already).
- **reasonHash must be hashed over the final (trimmed) message**, after the <1000-byte trim, not before — otherwise the hash won't match what's on HCS.
- **HBAR gas.** The officer account burns HBAR per write; keep it funded (same lesson as the member accounts; `scripts/fund-agents.ts` doesn't cover netted-agent — top it up separately if low). A drained officer surfaces as a write failure, not a logic bug.
- **LLM on for testnet, off for sim (`LLM_MODE`).** The recorded Hedera demo must show the model actually deciding, so the live service runs `LLM_MODE=always` and the HCS `llm` field reads `ok` (or `fallback`), never a wall of `none`. Sim sweeps run `off` for speed/determinism. The unconditional fallback means a quota problem degrades to `fallback` and the deterministic choice, never a broken run — so qualification still doesn't *depend* on the free tier, it just showcases it when available. Validity and amounts remain in code, so "the model proposes, code disposes" holds in every mode.
- **No schedule peeking.** The agent reads forecasts only via the data agent; never `/internal/schedule` (03 §4.1), or the experiments are invalid.
- **Don't await HCS before time-critical writes** (bridges near a deadline, defaults) — submit then send, reconcile in the exec message.
- **Sim/testnet parity.** Policy imports only the adapters; running the same policy under `SimExecution` must reproduce the testnet decision sequence (S2 conformance check).
