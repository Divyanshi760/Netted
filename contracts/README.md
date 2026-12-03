# Netted contracts

Run `pnpm build:contracts` from the workspace root. The Foundry project has the HTS association interface and directories for the Netted source, local tests, and deployment script. The production contract will follow the contract spec.

The IOU EIP-712 domain name is `Netted` and the version is `1`. Agent code imports those values as `NETTED_EIP712_NAME` and `NETTED_EIP712_VERSION` from `@netted/shared`.
