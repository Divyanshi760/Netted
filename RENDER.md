# netted-edge — Render deployment

One free Render **web service** that runs four processes behind a default-deny proxy, giving the
ENS records a stable public host without the laptop tunnel.

```
                         Render ($PORT, 0.0.0.0)
                          edge-proxy  ──────────────┐  default-deny allowlist
                               │                     │
        ┌──────────────────────┼─────────────────────┼───────────────┐
   data-agent :4002       netted-agent :4004     ens-relay :4005 (loopback)
   x402 pool price        PAUSED + key-less       the ONLY writer (NETTED_AGENT_KEY)
```

A `supervisor` (the service entrypoint) spawns the four, gives each a **tailored env**, restarts a
crashed child, exits non-zero on a crash loop (Render restarts the service), and shuts down cleanly
on SIGTERM.

## ⚠️ SINGLE-WRITER WARNING

`ens-relay` on Render holds **`NETTED_AGENT_KEY`** and writes Sepolia ENS records. The relay (and
any officer) using that key must **never run in two places at once** — two signers share one nonce
and will clobber each other. **Stop the laptop `ens-relay` (and any laptop officer) before this
service starts writing.** `netted-agent` on Render is **paused and key-less**, so the only writer
here is the relay. The supervisor prints this warning on every boot.

Check the laptop before deploying:
```sh
lsof -i :4002 -i :4004 -i :4005   # data-agent / netted-agent / ens-relay — kill any that are running
```

## Secrets audit (names only)

| Process | Secrets it needs | Notes |
|---|---|---|
| ens-relay | **NETTED_AGENT_KEY**, **SEPOLIA_RPC_URL** | the sole writer; signs Sepolia record updates |
| data-agent | **DATA_AGENT_KEY** | its own Hedera key (x402 fee payer); `DATA_AGENT_ACCOUNT_ID` is public |
| netted-agent | **none** | runs paused + key-less: read-only indexer + free quotes + A2A card |
| edge-proxy | **none** | pure forwarder |

**Never needed (and never passed to any child):** `SEPOLIA_OWNER_KEY`, the member private keys in
`data/agents.json`, `DEPLOYER_KEY`, `SOLVER_A_KEY`/`SOLVER_B_KEY`, `LLM_API_KEY`, `INTERNAL_SECRET`,
`HCS_TOPIC_ID`. The supervisor strips **all** secrets from every child, then re-grants only the ones
above — so a bug in one process cannot reach another's key.

## Env vars

Public values are baked into `render.yaml`. Only these three are set in the Render dashboard
(`sync: false`):

| Name | Where to find it | Secret |
|---|---|---|
| `NETTED_AGENT_KEY` | your `.env` → `NETTED_AGENT_KEY` | **yes** |
| `DATA_AGENT_KEY` | `data/agents.json` → `data.privateKey` | **yes** |
| `SEPOLIA_RPC_URL` | your `.env` → `SEPOLIA_RPC_URL` (may embed an API key) | **yes** |

Public (already in `render.yaml`, no action): `DATA_AGENT_ACCOUNT_ID` (`0.0.11727559`),
`NETTED_CONTRACT`, `LUSD_EVM`, `LUSD_TOKEN_ID`, `LCOL_EVM`, `LCOL_TOKEN_ID`, `LCOL_LUSD_PAIR`,
`SAUCERSWAP_ROUTER`, `SAUCERSWAP_FACTORY`, `NETTED_AGENT_ADDRESS`, `ENS_PARENT`. Public URLs
(`PUBLIC_NETTED_AGENT_URL`, `PUBLIC_DATA_AGENT_URL`) are derived automatically from Render's
`RENDER_EXTERNAL_URL`.

## What changed so nothing depends on gitignored files

- **config**: added `DATA_AGENT_ACCOUNT_ID` + `DATA_AGENT_KEY`.
- **data-agent**: reads its account from env first; the `data/agents.json` read is now a local-dev
  fallback only (on Render the env vars are used).
- **edge-proxy** (new `services/edge`): reads only `process.env` (`PROXY_PORT`/`PORT`, `PROXY_HOST`,
  `DATA_AGENT_URL`, `NETTED_AGENT_URL`) — never `.env`. Supersedes the laptop `scripts/edge-proxy.ts`
  + `scripts/edge.sh` (ngrok), which can be removed once Render is live.
- **ens-relay**: added `RELAY_READ_ONLY=true` (a true dry run — computes batches, writes nothing) for
  safe rehearsals; not used in production.

## Public routes (allowlist) vs blocked

Exposed: `GET /agent/health`, `GET /agent/.well-known/agent-card.json`, `POST /a2a`,
`GET /data/health`, `GET /data/.well-known/agent-card.json`, `POST /data/a2a`,
`GET /data/v1/lcol/price`. Everything else is 404/403, including `/internal` (403), `/.env`,
`/agent/decisions`, `/agent/state`, `/agent/quotes/evaluate`, and **`/data/v1/forecast*`**.

**Forecast is intentionally not public:** the forecast product needs the orchestrator
(`/internal/schedule`), which is not on the edge host, so advertising it would 503 after payment.
Only `lcol-price` is self-contained. When you regenerate the agent cards in phase 2, drop the
`forecast` skill from the data card (or deploy the orchestrator too) so the card doesn't over-claim.

## Local rehearsal results (verified 2026-12-06)

Built to JS and ran all four under the supervisor on a throwaway port, env-only, with a dummy relay
key + `RELAY_READ_ONLY=true` (zero chain writes):
- allowlist: health/cards `200`, `lcol/price` `402`, `/a2a` + `/data/a2a` `200`;
- blocked: `/internal` `403`; `.env`, `/decisions`, `/state`, `/quotes/evaluate`, `/forecast*`, `/pause` all `404`;
- rate limit: `/a2a` returns `429` after 10/min per IP;
- **peak RSS ≈ 163 MB** across supervisor + 4 children (free tier is 512 MB → no split needed);
- killed each of the four processes → supervisor restarted each and routes recovered;
- SIGTERM → clean shutdown (exit 0); **0 Sepolia writes**.

## Deploy — click by click

**1. Push to GitHub** (you commit; see the chat report for the file list, incl. `pnpm-lock.yaml`).
Render builds only what is on GitHub.

**2. Render → New → Blueprint.** Connect `github.com/Divyanshi760/Netted`, pick branch `main`.
Render reads `render.yaml` and shows the `netted-edge` web service (free, Oregon).

**3. Set the three secrets** when prompted (they show as "sync: false"):
`NETTED_AGENT_KEY`, `DATA_AGENT_KEY`, `SEPOLIA_RPC_URL`. Paste the values from the sources in the
env table above. Leave everything else as defined.

**4. Apply / Create.** Watch the build (`pnpm install` + filtered `pnpm build`) then the health check
on `/agent/health`. First boot can take ~30–60 s while the indexer warms (it returns 503 until the
first poll, then 200).

**5. Copy the URL** — `https://netted-edge-XXXX.onrender.com` (rename the service to get
`https://netted-edge.onrender.com` if you prefer). Give this URL back to me for phase-3 verification.

## Keep-alive — cron-job.org

Free Render spins down after 15 min idle. Keep it warm:
1. Sign in at cron-job.org → **Create cronjob**.
2. **URL**: `https://<your-service>.onrender.com/agent/health`
3. **Schedule**: every 5 minutes (`*/5 * * * *`).
4. Enable **failure notifications** (email) so you learn if it falls over.
5. Save & enable.
