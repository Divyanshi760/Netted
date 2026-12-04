# Deployment scripts

Run `pnpm export:abis` after changing the contract. This builds Netted and generates `packages/shared/abis/Netted.ts`. Import `nettedAbi` from `@netted/shared/abis/Netted` after building the shared package.

Run `pnpm create:tokens` with `DEPLOYER_ACCOUNT_ID` and the raw ECDSA `DEPLOYER_KEY` in the root `.env`. The account needs test HBAR and an EVM alias. The script creates HTS LUSD and LCOL on Hedera testnet, gives the deployer the supply key and treasury, and saves the token IDs and EVM addresses to `.env`.

The script records a transaction ID before submitting each creation. If the run is interrupted, it checks that receipt before it can proceed. If Hedera cannot resolve a saved transaction ID, verify its status before clearing the corresponding `*_CREATE_TX_ID` entry.

Run `pnpm create:pool` after creating both tokens. The script verifies the SaucerSwap V1 testnet router and factory, reads the current fee and exchange rate, and creates the LCOL/LUSD pair with 2,000 LCOL and 1,700 LUSD. It saves the router, factory, and pair addresses to `.env` after checking the reserves and the deployer's LP balance.

For the existing testnet deployment, `node --import tsx scripts/provision-fleet.ts --check` reads the member state and lists missing accounts. Run without `--check` to provision the catalog balances and deposits, grant bounded settlement allowances, and bring existing members to base collateral credit through the contract's officer step limit.

Run `node --import tsx scripts/setup-ens.ts` after provisioning. Run `node --import tsx scripts/verify-ens.ts` to check the eight-member fleet, service identities, Hedera address records, and member collateral and credit records.
