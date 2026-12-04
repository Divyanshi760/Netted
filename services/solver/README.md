# solver

Solver A runs `greedy-long` against open Netted IOUs on Hedera testnet. It recovers the winning proposal from calldata when restarting with a round pending.

Run `pnpm start` after building the workspace with `NETTED_CONTRACT` and `SOLVER_A_KEY` configured. The service listens on port 4003 and exposes `/health`, `/state`, and `/events`.
