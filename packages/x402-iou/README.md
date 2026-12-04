# x402-iou

The x402 v2 credit purchase pairs `buyOnCredit` with `createCreditSeller`. The buyer checks the seller's ENS identity and signs a Netted IOU. The seller checks the buyer's live ENS status and on-chain available credit before issuing the IOU and returning the paid response.

The testnet purchase command in the root README runs one buyer and one seller. It stores request and receipt state for the lifetime of the local seller process.
