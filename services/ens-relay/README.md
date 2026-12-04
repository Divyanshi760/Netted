# ens-relay

Keeps each Netted member's **5 dynamic ENS records** on Sepolia in sync with the Netted contract on
Hedera.

```
Hedera: Netted contract ──indexer SSE (trigger)──▶ relay ──getMember (source of truth)──▶ queue ──multicall(setText)──▶ Sepolia resolver
```

## What it does

- Subscribes to the indexer's `GET {NETTED_AGENT_URL}/events`. **Events are triggers only** — the
  value written always comes from a pinned `getMember` read, never the event payload.
- Diffs and throttles through a **single write queue** (`queue.ts`): `netted.status` writes
  immediately; the numeric records (`creditLimit`, `outstanding`, `deposit`) write at most every
  `ENS_NUMERIC_INTERVAL_SEC` (default 180 s) per name, or sooner on a **>10%** move. A newer value
  for the same name+key drops the stale queued one. When several names are ready, status writes go
  first.
- Writes each name's changed records as one `multicall([setText…])` on **that name's own resolver**,
  signing with `NETTED_AGENT_KEY`. One account = one nonce = **one write at a time**.
- **No retries.** A failed write drops its in-flight keys; the reconcile re-detects the drift.
- **Reconciles** on startup and every 5 minutes: reads every member, compares with ENS, and writes
  only real drift. It ignores `updatedAt` and applies the same 10% tolerance as the throttle, so a
  reconcile on an in-sync economy writes nothing (no 5-minute ETH burn).
- Emits `ens.updated` (shape: `packages/shared/src/relay-events.ts`) on `GET /events` **after** the
  receipt confirms, so a reader that reacts to it sees the new value. Also serves `/health` and
  `/state`.

## Record format

Values are **human-readable decimals**, documented here because the seller and the dashboard both
read them:

| Key | Format | Example |
|---|---|---|
| `netted.status` | word: `active` / `at_risk` / `in_default` / `pruned` | `active` |
| `netted.creditLimit` | LUSD, 6 dp, trailing zeros trimmed | `100.5` |
| `netted.outstanding` | LUSD, 6 dp | `0` |
| `netted.deposit` | LCOL, 8 dp | `10.5` |
| `netted.updatedAt` | unix seconds of the triggering observation | `1796382822` |

> On its **first** startup the relay rewrites the numeric records once to migrate them from the raw
> base-unit values written by `setup-ens.ts` to this format. After that, restarts re-seed the cache
> from ENS and the reconcile writes only genuine drift.

## Operating rules

- **The relay is the only process that may send Sepolia transactions with `NETTED_AGENT_KEY` while
  it runs.** The Netted agent uses the same key only on Hedera — separate chains, separate
  nonces. Running `setup-ens.ts` (owner key) concurrently is fine; running a second agent-key sender
  is not — the nonces collide.
- On startup it logs the signer address, its Sepolia balance, and the guard mode.
- **Low-balance guard:** below 0.02 ETH the relay drops to **status-only** writes and warns; numeric
  changes wait in the queue until the balance recovers. Status (a default) still propagates.
- The relay is a trusted bridge; any value can be verified by reading the Netted contract directly
  (`netted.contract`).

## Out of scope

Prune/regrow and the internal fleet API, `netted.fleet` rewrites, and the A2A / ENSIP-28 / ERC-8004
records. Events without a member address (e.g. `clearing.applied`) are not handled per-event; their
effect on `outstanding` is picked up by the reconcile.

## Run

Needs the indexer (netted-agent, port 4004) running for live triggers. Build the workspace, then
`pnpm --filter @netted/ens-relay dev`. Tests: `pnpm --filter @netted/ens-relay test`.

Config (via `packages/shared/src/config.ts`): `SEPOLIA_RPC_URL`, `NETTED_AGENT_KEY`,
`NETTED_CONTRACT`, `HEDERA_RPC_URL`, `ENS_PARENT`, `NETTED_AGENT_URL`, `ENS_NUMERIC_INTERVAL_SEC`.
