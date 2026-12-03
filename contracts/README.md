# Netted contracts

Run `pnpm build:contracts` from the workspace root. The Foundry project has the HTS association interface and directories for the Netted source, local tests, and deployment script. The production contract will follow the contract spec.

The IOU EIP-712 domain name is `Netted` and the version is `1`. Agent code imports those values as `NETTED_EIP712_NAME` and `NETTED_EIP712_VERSION` from `@netted/shared`.

Run `forge test` from this directory for the unit and stateful invariant tests. To check production runtime size, run `forge build --sizes --skip test --skip script`. The build prioritizes runtime size with one optimizer run and omits the CBOR metadata trailer.

`script/Deploy.s.sol` reads `LUSD_EVM`, `LCOL_EVM`, `SAUCERSWAP_ROUTER`, `LCOL_LUSD_PAIR`, and `DEPLOYER_KEY` from the environment. It deploys Netted with the spec defaults and gives the deployer the admin role. Run `forge script script/Deploy.s.sol:Deploy --rpc-url "$HEDERA_RPC_URL" --gas-estimate-multiplier 120` to simulate. Token association, role grants, and funding are separate post-deployment transactions.
