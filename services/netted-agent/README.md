# netted-agent

Indexes Netted contract events on Hedera and evaluates liquidity-aware quotes. A quote recommendation that differs from the cheapest affordable quote writes an audit decision to HCS when the topic is configured.

Run `pnpm start` after building the workspace. The service listens on port 4004 and exposes `GET /health`, `GET /state`, `GET /events`, and `POST /quotes/evaluate`. Quote prices are decimal-string LUSD base units. Set `CASH_RESERVE_LUSD` to configure the buyer cash reserve, which defaults to 1 LUSD.
