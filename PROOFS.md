# Netted — on-chain proofs

Every row is a real transaction or HCS message. **Sourcing rule:** hashes here come *only* from
(a) this session's own run records, or (b) reading the chain live (HCS topic `0.0.11727266` on the
Hedera mirror node; Sepolia via the Universal Resolver / RPC). Anything not found that way is marked
**MISSING** and is *not* reconstructed from memory.

- Hedera testnet contract: `0x531b0Cbfa16B1509a267dEAFfB5A20ad9B04dEF0` (`0.0.11718808`)
- HCS audit topic: `0.0.11727266`
- ENS parent (Sepolia): `netted.eth`
- ERC-8004 IdentityRegistry (Sepolia): `0x8004A818BFB912233c491871b3d84c89A494BD9e`

Links: HCS message → `https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/<seq>` ·
Hedera tx → `https://hashscan.io/testnet/transaction/<hash>` ·
Sepolia tx → `https://eth-sepolia.blockscout.com/tx/<hash>`.

## Officer decisions & executions (HCS topic `0.0.11727266`, read from chain)

Each officer action is audited as a `decision` followed by an `exec` carrying the execution transaction, status, and hash of the decision bytes. The table links to the execution transactions and HCS messages.

| Proof | HCS seq (decision/exec) | Execution tx | What it proves | Link |
|---|---|---|---|---|
| Credit-limit raise (writer `0x75DE…`) | 6 / 7 | `0xbe6d86b04734e43131807a5fcb49c3daaff3885c1c69d60acc3703cca73da503` | Officer raises a member's credit with an on-chain `reasonHash`; exec `ok` | [tx](https://hashscan.io/testnet/transaction/0xbe6d86b04734e43131807a5fcb49c3daaff3885c1c69d60acc3703cca73da503) · [HCS 7](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/7) |
| **S4 — bridge loan** (render `0x0e9d…`) | 10 / 11 | `0xf80d0f5d6b7cbeefa009f3b73c3f5bcbcdd596076ae18b012f443df34a3166ea` | Bridge loan issued to avoid a cascade (`benefit 6.06`, incoming `24.0`) | [tx](https://hashscan.io/testnet/transaction/0xf80d0f5d6b7cbeefa009f3b73c3f5bcbcdd596076ae18b012f443df34a3166ea) · [HCS 11](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/11) |
| **Live default — declare** (`0x451d…`, IOU 66) | 12 / 13 | `0x68e61f1904ae499e5f8203a88f67d675e2812995783488080edaa6061c8e0e3a` | Default declared on an unpaid IOU past grace | [tx](https://hashscan.io/testnet/transaction/0x68e61f1904ae499e5f8203a88f67d675e2812995783488080edaa6061c8e0e3a) · [HCS 13](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/13) |
| **Live default — liquidation / swap** | 14 / 15 | `0x4da28620b538d79cc0c9c4b2797df0aa8cff3a3a057e76ee5b182d3a90af2e95` | Collateral swapped (`lcolIn 1.0`, `minOut 0.8216`, `quoteOut 0.8470`) | [tx](https://hashscan.io/testnet/transaction/0x4da28620b538d79cc0c9c4b2797df0aa8cff3a3a057e76ee5b182d3a90af2e95) · [HCS 15](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/15) |
| **Live default — recovery** | 16 / 17 | `0x5d6d6a8a55016ed40fedaafe2451325e099225c75d8645528d52f79477419694` | Recovery pot distributed to claimants | [tx](https://hashscan.io/testnet/transaction/0x5d6d6a8a55016ed40fedaafe2451325e099225c75d8645528d52f79477419694) · [HCS 17](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/17) |
| **Run A — credit change** (editor `0x0bbb…`, 13.6 → 18.6 LUSD) | 22 / 23 | `0x2adc101a60bec6a8fef01b065f83e3a29b367fa38b7bde1740afb106bdcce515` | The supervised credit raise that run A synced to ENS | [tx](https://hashscan.io/testnet/transaction/0x2adc101a60bec6a8fef01b065f83e3a29b367fa38b7bde1740afb106bdcce515) · [HCS 23](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/23) |
| **Regrow** (prune editor `0x0bbb…` → editor-2) | 40 / 41 | `0xef0befd052048c1029da1358abe72b974870a3392b0612b134f32bb8df8f0545` | Officer-decided prune+regrow; exec tx is the Sepolia resolver deploy | [tx](https://eth-sepolia.blockscout.com/tx/0xef0befd052048c1029da1358abe72b974870a3392b0612b134f32bb8df8f0545) · [HCS 41](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/41) |
| **Gemini-assisted credit cut** (editor `0x0bbb…`) | 42 / 43 | `0xeb9d7faef6b7e63f863c0cb806f1a1c986fc44207e65d699d62317a31b0300a6` | Gemini returned the only eligible action. Editor's limit fell from 18.6 to 13.586416 LUSD. | [tx](https://hashscan.io/testnet/transaction/0xeb9d7faef6b7e63f863c0cb806f1a1c986fc44207e65d699d62317a31b0300a6) · [HCS 42](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/42) · [HCS 43](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/43) |
| **Gemini-selected liquidation** (test fixture `0x562c…`) | 81 / 82 | `0xc55b39a2e412dedf266bb09990811e6f85dccea996d0a888f788535730cd0213` | On one snapshot, the deterministic sale was 0.59076842 LCOL with a 0.485 LUSD minimum. Gemini selected 0.60904407 LCOL with a 0.5 LUSD minimum, matching the unpaid claim. The swap returned 0.515463 LUSD. | [tx](https://hashscan.io/testnet/transaction/0xc55b39a2e412dedf266bb09990811e6f85dccea996d0a888f788535730cd0213) · [HCS 81](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/81) · [HCS 82](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/82) |
| **Model proof fixture recovery** (test fixture `0x562c…`) | 83 / 84 | `0xc969e65028d6bf16b3e9b74e0f34cac5b226d1b2765b5c6391054bdbcd069ff9` | Recovery paid creditors 0.5 LUSD with zero shortfall and returned the 0.015463 LUSD surplus to the member. | [tx](https://hashscan.io/testnet/transaction/0xc969e65028d6bf16b3e9b74e0f34cac5b226d1b2765b5c6391054bdbcd069ff9) · [HCS 84](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/84) |
| **Gemini-selected liquidation (fresh run, 2026-12-06)** (fixture `0x86B2…8d9d`) | 87 / 88 | `0xf0c9dee6f3c18f7800964ab95d4ac49dcebf331d8f07eac3d086a2ec2312a97b` | `LLM_MODE=always`. Deterministic baseline was `sell_59112762` (0.591 LCOL, 0.485 LUSD min). Gemini selected `sell_60941438` (0.609 LCOL, 0.5 LUSD min) to cover the 0.5 LUSD claim fully and avoid a follow-up swap. Decision records `llm: ok`, model `gemini-3.5-flash-lite`; the SwapExecuted `reasonHash` matches the decision bytes (parity verified independently). | [tx](https://hashscan.io/testnet/transaction/0xf0c9dee6f3c18f7800964ab95d4ac49dcebf331d8f07eac3d086a2ec2312a97b) · [HCS 87](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/87) · [HCS 88](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/88) |
| **Fresh-run fixture recovery** (fixture `0x86B2…8d9d`) | 89 / 90 | `0x6d6651915f49d0914b839978deb28ed56747b08d3c582e7880a5325ec93ea05e` | Recovery paid the creditor 0.5 LUSD with zero shortfall after the model-selected liquidation funded the claim. | [tx](https://hashscan.io/testnet/transaction/0x6d6651915f49d0914b839978deb28ed56747b08d3c582e7880a5325ec93ea05e) · [HCS 90](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11727266/messages/90) |

The liquidation decision records `llm: ok`, model `gemini-3.5-flash-lite`, and both candidate IDs. The Keccak-256 of the exact HCS sequence 81 bytes is `0x73e24c8f3fc397ec3b9c59eeaaaf77192644d6d5b428ed1b04448da3b2835604`, matching sequence 82 and the independently read `SwapExecuted` event.

The first supervised attempt agreed with the deterministic candidate and sent no transaction. The prompt was clarified to ask the model to weigh the possible shortfall at the slippage floor against the added pool impact. The next attempt selected the slippage-buffered sale. This demonstrates model influence in that run.

> Note: HCS seq 18–39 are additional `credit_limit` decisions; most exec as `skipped` (guardrails/step
> caps). seq 8–9 are data-agent `data_cost` records (`0.0.11727559@…`). seq 1 is the topic `test` message.
>
> **Audit correction (seq 78).** The regrow decision at **seq 40** recorded its subject/`prune`/`replaces`
> address as `0x0e9d30296b…` (which is **render**), due to a label→account mapping bug in the driver
> (`member-d` was used instead of resolving the catalog label `editor`). The ENS prune itself targeted
> `editor.netted.eth` **by name** and is correct (verify-ens passes) — only the audit metadata was wrong.
> HCS is immutable, so an addendum was submitted at **seq 78** (`type:"correction"`, `corrects:40`,
> correct address `0x0bbb19ef2a…` = **editor**). The bug is fixed in `scripts/regrow.ts` (now resolves
> the prune address from the fleet catalog by label).

## ENS identity (Sepolia — this session's run records)

| Proof | tx / id | What it proves | Link |
|---|---|---|---|
| **ERC-8004 registration** — netted-agent (agentId 11702) | `0xc6aa0c9cf2495321742acc17e815c2c3c2895526569ff2aba077baf83d0e7daf` | Agent registered on the ERC-8004 IdentityRegistry | [tx](https://eth-sepolia.blockscout.com/tx/0xc6aa0c9cf2495321742acc17e815c2c3c2895526569ff2aba077baf83d0e7daf) |
| ERC-8004 registration — writer (agentId 11703) | `0x8d436bbed0fe1352235878c4929c11abfce0b3dc7d23c4410f7fb16ff0fbbe11` | " | [tx](https://eth-sepolia.blockscout.com/tx/0x8d436bbed0fe1352235878c4929c11abfce0b3dc7d23c4410f7fb16ff0fbbe11) |
| ERC-8004 registration — analyst (agentId 11704) | `0xc86776e8848e47168caf507222932ae6cff296beb3686bba75d6f1c474a7e3ab` | " | [tx](https://eth-sepolia.blockscout.com/tx/0xc86776e8848e47168caf507222932ae6cff296beb3686bba75d6f1c474a7e3ab) |
| **ENSIP-25 record** — writer `agent-registration[…][11703]="1"` | `0x20829c36b650d0357a846b9cfaa9a2d0ed691c97684e35d03da6d7938917d495` | ENS name asserts ownership of its ERC-8004 entry | [tx](https://eth-sepolia.blockscout.com/tx/0x20829c36b650d0357a846b9cfaa9a2d0ed691c97684e35d03da6d7938917d495) |
| ENSIP-25 record — analyst `[…][11704]="1"` | `0x5c83410fd387efdddf06cd1b3167c37d54241222e29368ece021a745cfb2c327` | " | [tx](https://eth-sepolia.blockscout.com/tx/0x5c83410fd387efdddf06cd1b3167c37d54241222e29368ece021a745cfb2c327) |
| ENSIP-25 record — netted-agent `[…][11702]="1"` | `0xf8533171eb66c84c5e5ecf91b8cac95e9eee5c16a23b6aa110b6e0730bdca2ce` | Initial write; later re-seeded on the redeployed resolver (below) | [tx](https://eth-sepolia.blockscout.com/tx/0xf8533171eb66c84c5e5ecf91b8cac95e9eee5c16a23b6aa110b6e0730bdca2ce) |
| **netted-agent resolver redeploy** — deploy new resolver `0x1C547BE3…8948` | `0x14ca7fd39d4e55e1438fb2c0c3b595cde43c7cc1ea5eb1ac04d247e86fcf55f5` | Resolver redeployed with `SET_DATA`, records copied faithfully | [tx](https://eth-sepolia.blockscout.com/tx/0x14ca7fd39d4e55e1438fb2c0c3b595cde43c7cc1ea5eb1ac04d247e86fcf55f5) |
| netted-agent resolver redeploy — `setResolver` | `0xb6496efdb94998b6cc46d9a09cf504703c7819feb446677d6a49f47ae090a3cd` | Name re-pointed to the new resolver | [tx](https://eth-sepolia.blockscout.com/tx/0xb6496efdb94998b6cc46d9a09cf504703c7819feb446677d6a49f47ae090a3cd) |
| **ENSIP-28** — netted-agent two-chain listing (11155111 + 296) | `0x0b73f9a103dbbd66e8f91ff1d32b7cae16b2e2c46aee99f866fc16c0812ae68c` | `accounts[chainId]` + signed consent proofs, ecrecover-verified | [tx](https://eth-sepolia.blockscout.com/tx/0x0b73f9a103dbbd66e8f91ff1d32b7cae16b2e2c46aee99f866fc16c0812ae68c) |

## Phase-1 ENS URL/agent records (Sepolia, owner-signed, 2026-12-06)

`setup-ens.ts --urls --phase1` wrote `url`, `agent-endpoint[web]`, `agent-endpoint[a2a]` (Vercel card URLs, data + netted-agent only) and `agent-context` to each name's resolver. No record embeds the tunnel host (phase 2 writes `netted.x402Endpoint` + the data `agent-context` once the Render URL exists). Every record was read back from Sepolia and matched. Owner `0x0c36…8436`, 43 records across 14 multicalls, ~0.00000076 ETH.

| Name | multicall tx | Link |
|---|---|---|
| writer.netted.eth | `0xb967268f1d2b4450e393b90e8c536ba72a85f8dd5c61a602d8000b6c36e599eb` | [tx](https://eth-sepolia.blockscout.com/tx/0xb967268f1d2b4450e393b90e8c536ba72a85f8dd5c61a602d8000b6c36e599eb) |
| analyst.netted.eth | `0xc9017f27dbc2031d60f1e584ca0c0cad1ff7c2a06f01cc669f54ad0add39cb63` | [tx](https://eth-sepolia.blockscout.com/tx/0xc9017f27dbc2031d60f1e584ca0c0cad1ff7c2a06f01cc669f54ad0add39cb63) |
| sage.netted.eth | `0xea478ebc11225463f73edd161793d5181ea4e8a9c359587ebe16f56a6d0cd836` | [tx](https://eth-sepolia.blockscout.com/tx/0xea478ebc11225463f73edd161793d5181ea4e8a9c359587ebe16f56a6d0cd836) |
| render.netted.eth | `0x3ff07723c973d250d81e27c4c9fcb43a6542f87bf3fdf0d77067b3ba21829026` | [tx](https://eth-sepolia.blockscout.com/tx/0x3ff07723c973d250d81e27c4c9fcb43a6542f87bf3fdf0d77067b3ba21829026) |
| scout.netted.eth | `0x370e339d67d54ba93b2045b6f5424e4e50898680c4372cde5199074895b7000a` | [tx](https://eth-sepolia.blockscout.com/tx/0x370e339d67d54ba93b2045b6f5424e4e50898680c4372cde5199074895b7000a) |
| quant.netted.eth | `0x1f5002ff968dac0e08ccecf29e80a353eb0023ca72d334de12c7933d4dcad064` | [tx](https://eth-sepolia.blockscout.com/tx/0x1f5002ff968dac0e08ccecf29e80a353eb0023ca72d334de12c7933d4dcad064) |
| translate.netted.eth | `0x1503646274d42bd0eb3a4c4d6a97171fd58f435931a13b2d1641ee4772073593` | [tx](https://eth-sepolia.blockscout.com/tx/0x1503646274d42bd0eb3a4c4d6a97171fd58f435931a13b2d1641ee4772073593) |
| editor.netted.eth | `0xf5fdac26f7361a1dcfc9a31baf21b8bdfbe2c2deadfaa1a84ed05af707f01b8c` | [tx](https://eth-sepolia.blockscout.com/tx/0xf5fdac26f7361a1dcfc9a31baf21b8bdfbe2c2deadfaa1a84ed05af707f01b8c) |
| data.netted.eth | `0x018e2829d8ac06a48d237da281439ab16b1fc6b5ec10d2000e36f6357a6efeae` | [tx](https://eth-sepolia.blockscout.com/tx/0x018e2829d8ac06a48d237da281439ab16b1fc6b5ec10d2000e36f6357a6efeae) |
| netted-agent.netted.eth | `0x85dc739c1fc01ed0c0c2ce3f244e98c973b998f66afaa7d081942bf4c75c5420` | [tx](https://eth-sepolia.blockscout.com/tx/0x85dc739c1fc01ed0c0c2ce3f244e98c973b998f66afaa7d081942bf4c75c5420) |
| market.netted.eth | `0x9044d7511d7ad328dceb56de20db69adbbc548523b3bf2e8778ac7647e9395f4` | [tx](https://eth-sepolia.blockscout.com/tx/0x9044d7511d7ad328dceb56de20db69adbbc548523b3bf2e8778ac7647e9395f4) |
| solver-a.netted.eth | `0x5539544cb6bd8f263146b9ab8796ed7a4e3be2f96a1021516735cf4c5b562c30` | [tx](https://eth-sepolia.blockscout.com/tx/0x5539544cb6bd8f263146b9ab8796ed7a4e3be2f96a1021516735cf4c5b562c30) |
| solver-b.netted.eth | `0xd4353974bf2c204ab68d34312dc29e07e26a187991393ed5add777e5594f1ac6` | [tx](https://eth-sepolia.blockscout.com/tx/0xd4353974bf2c204ab68d34312dc29e07e26a187991393ed5add777e5594f1ac6) |
| editor-2.netted.eth | `0x8f155d58bc0b162bf80db08ae9e3e7686a81bcd9591dc81a83450e132d654244` | [tx](https://eth-sepolia.blockscout.com/tx/0x8f155d58bc0b162bf80db08ae9e3e7686a81bcd9591dc81a83450e132d654244) |

## Phase-2 ENS records + live edge paid call (2026-12-06)

The `netted-edge` Render service (`https://netted-edge.onrender.com`) is the stable public host.

- **Live x402 paid call** — `translate` (`0.0.11727541`) bought `lcol-price` from `data` (`0.0.11727559`) for **0.01 LUSD** through `https://netted-edge.onrender.com/data/v1/lcol/price`; the data agent verified the signed transfer, paid the Hedera fee and returned live pool data. [tx](https://hashscan.io/testnet/transaction/0.0.11727559-1796501404-555804814)
- **Phase-2 ENS write** — owner set `data.netted.eth` `netted.x402Endpoint` = `https://netted-edge.onrender.com/data/v1` and its `agent-context` (sells `lcol-price` only). Read back from Sepolia. [tx](https://eth-sepolia.blockscout.com/tx/0x3bc233f60bb1ed13e6ad49e6ddbcba9dea3f6ea2cb2d7f3f182139196cfeb4ec)

## Regrow — full ENS transaction set (Sepolia, this session's run records)

| Step | tx | Link |
|---|---|---|
| deploy editor-2 resolver `0x1Ad413eC…1684` | `0xef0befd052048c1029da1358abe72b974870a3392b0612b134f32bb8df8f0545` | [tx](https://eth-sepolia.blockscout.com/tx/0xef0befd052048c1029da1358abe72b974870a3392b0612b134f32bb8df8f0545) |
| grant agent 5 setter keys | `0x24b8ecdacdef33bf6944a1fcd502d179ea4cc9972c1c3ef13f9e2ed7010c9da9` | [tx](https://eth-sepolia.blockscout.com/tx/0x24b8ecdacdef33bf6944a1fcd502d179ea4cc9972c1c3ef13f9e2ed7010c9da9) |
| register `editor-2` subname | `0x232da5b8259233b042da3169add20df9fcabcb62db3b0c71f6119ba52cdeacba` | [tx](https://eth-sepolia.blockscout.com/tx/0x232da5b8259233b042da3169add20df9fcabcb62db3b0c71f6119ba52cdeacba) |
| `netted.fleet` → `…,editor-2` | `0x52b5e4c5cb9b1a32c52b2a0d1de50c14eab7ffaee23b312a3c5c819fa0edde92` | [tx](https://eth-sepolia.blockscout.com/tx/0x52b5e4c5cb9b1a32c52b2a0d1de50c14eab7ffaee23b312a3c5c819fa0edde92) |
| `netted.pruned` → `editor` | `0x4727bfe5825e2c4d556d7cc3639a2ebc31356800087e36c960cf66c7256b92a2` | [tx](https://eth-sepolia.blockscout.com/tx/0x4727bfe5825e2c4d556d7cc3639a2ebc31356800087e36c960cf66c7256b92a2) |
| `editor.netted.status` → `pruned` | `0xab56bd82946a5318f8b2c1f496a2eedb08af5e3cde331fd56a8a890e130376f1` | [tx](https://eth-sepolia.blockscout.com/tx/0xab56bd82946a5318f8b2c1f496a2eedb08af5e3cde331fd56a8a890e130376f1) |
| editor-2 Hedera account (not joined to contract) | id `0.0.11743183` (evm `0x289b2e1C433c85988756D1Ba1562331D0890961B`) — AccountCreate tx hash not captured by the driver | [account](https://hashscan.io/testnet/account/0.0.11743183) |

## Tier-1 & S-scenario proofs (read from the Netted contract event logs + mirror node)

All verified against the chain before listing: the clearing/IOU rows were decoded from this
contract's `results/logs`; the S4 rows were each looked up on the mirror node (result `SUCCESS`,
recipient = the Netted contract / data account).

| Proof | tx / id | What it proves (event / result) | Link |
|---|---|---|---|
| **Tier-1 loop clearing** | `0x75a98b0c9d5df5284612e97316187203e94d50249bc32f418c1461c7bdc3ab2c` | `ClearingApplied` emitted (first of 4 on this contract); a debt loop was netted and cleared | [tx](https://hashscan.io/testnet/transaction/0x75a98b0c9d5df5284612e97316187203e94d50249bc32f418c1461c7bdc3ab2c) |
| Tier-1 clearing proposed | `0x108483f5a990939a1edf9818143d0280bfe4dea8dc7c5d642b92f72e5b55671b` | `ClearingProposed` (the solver's proposal before the apply) | [tx](https://hashscan.io/testnet/transaction/0x108483f5a990939a1edf9818143d0280bfe4dea8dc7c5d642b92f72e5b55671b) |
| **Round 1085 — clearing proposed** | `0xb1ac84abd2c9772fe0a0d57107db1fd6a80675a8b4391bc6cc432f2e952ffcf7` | `ClearingProposed` roundId 1085, solver `0x0EA7…6e66` (solver-a), score 3000000, `isBest=true` | [tx](https://hashscan.io/testnet/transaction/0xb1ac84abd2c9772fe0a0d57107db1fd6a80675a8b4391bc6cc432f2e952ffcf7) |
| **Round 1085 — clearing applied (finalized)** | `0x4d2ef0a937b6c94597f1f58d92bc2f702877444455ac53c6a13cbc67cc9483c1` | `ClearingApplied` roundId 1085, solver `0x0EA7…6e66`, score 3000000, `count=3`, reward 100000 | [tx](https://hashscan.io/testnet/transaction/0x4d2ef0a937b6c94597f1f58d92bc2f702877444455ac53c6a13cbc67cc9483c1) |
| **Purchase (IOU issuance)** | `0xce4c645728015282cb5b5efbcf43836ac889404982bb6eed43ebb7918793f63c` | `IOUIssued` emitted (first of 31); a buy-on-credit created an IOU | [tx](https://hashscan.io/testnet/transaction/0xce4c645728015282cb5b5efbcf43836ac889404982bb6eed43ebb7918793f63c) |
| **IOU 13 — buy analysis on credit** (writer `0x75DE…0296` → analyst `0xAb44…44b4`) | `0x32bf52e8862ef4c662dad305a638737e1f3fe86400a2a1be42daaecc088280cd` | Decoded `IOUIssued` id=13, amount 1 LUSD, debtor=writer, creditor=analyst. The seller verified the buyer's ENS address and on-chain available credit before issuing. | [tx](https://hashscan.io/testnet/transaction/0x32bf52e8862ef4c662dad305a638737e1f3fe86400a2a1be42daaecc088280cd) |
| **IOU 13 cleared — round 1087** | `0xa87dce0f1e902f6ab94d960f474017a8c1f1241abfcd7519ccfeab3c1b4d7065` | Decoded `ClearingApplied` roundId 1087, solver-a `0x0EA7…6e66`, score 3 LUSD. IOU 13 cleared with two fixture IOUs. This is the closure of the credit purchase. | [tx](https://hashscan.io/testnet/transaction/0xa87dce0f1e902f6ab94d960f474017a8c1f1241abfcd7519ccfeab3c1b4d7065) |
| **S4 — payment** (x402 forecast) | `0.0.11727559-1796403918-865124739` | Mirror: `SUCCESS`, `CRYPTOTRANSFER` to the data account `0.0.11727559` (the paid forecast) | [tx](https://hashscan.io/testnet/transaction/0.0.11727559-1796403918-865124739) |
| **S4 — bridge loan** | `0xf80d0f5d6b7cbeefa009f3b73c3f5bcbcdd596076ae18b012f443df34a3166ea` | Mirror: `SUCCESS`, to the Netted contract (also HCS seq 10/11 above) | [tx](https://hashscan.io/testnet/transaction/0xf80d0f5d6b7cbeefa009f3b73c3f5bcbcdd596076ae18b012f443df34a3166ea) |
| **S4 — repayment** | `0x249fa1f08114bfd97bdadde3ab84809aa516782e20fdee824f2cdc9e2f1b5114` | Mirror: `SUCCESS` (status `0x1`), to the Netted contract, selector `0x9a9c29f6` | [tx](https://hashscan.io/testnet/transaction/0x249fa1f08114bfd97bdadde3ab84809aa516782e20fdee824f2cdc9e2f1b5114) |

### S1 report run — clearing (the dashboard's 42.6% figure)

The live S1 report run issued 47 LUSD of gross obligations and cleared 20 LUSD (42.6%) across four consecutive rounds, settling the rest in cash. Each row is a `finalizeRound` call on the Netted contract (`0x531b…dEF0`), verified on the mirror node (selector `0xacf6be74`, consecutive ~45 s apart).

| Round | finalizeRound tx | Link |
|---|---|---|
| 1312 | `0x0ebd1413ef11915b80b755b465bcf912b6a4593585d6df28476c8df046d8ee66` | [tx](https://hashscan.io/testnet/transaction/0x0ebd1413ef11915b80b755b465bcf912b6a4593585d6df28476c8df046d8ee66) |
| 1313 | `0x6b89fc22ec1b1bbe0089ec4e550751be1b14805a6ff7b2d3e87dfd76a612b1a6` | [tx](https://hashscan.io/testnet/transaction/0x6b89fc22ec1b1bbe0089ec4e550751be1b14805a6ff7b2d3e87dfd76a612b1a6) |
| 1314 | `0xf1e3f4bbd94a78dac2e78eb4a85f9329916ee91152eea538e7cac386131d9f91` | [tx](https://hashscan.io/testnet/transaction/0xf1e3f4bbd94a78dac2e78eb4a85f9329916ee91152eea538e7cac386131d9f91) |
| 1315 | `0xd24d5074e7b907245200b3d2252ca7e603509067ae6990589e61a50b93434622` | [tx](https://hashscan.io/testnet/transaction/0xd24d5074e7b907245200b3d2252ca7e603509067ae6990589e61a50b93434622) |

## Still MISSING

| Proof | Status | Why |
|---|---|---|
| Relay restart test | **MISSING** | A relay-behavior test (restart → re-seed cache from ENS); it leaves no single on-chain transaction, so there is nothing on the contract logs or mirror node to cite. Evidence for it lives in the relay logs, not the chain. |

## Outside-agent onboarding — outsider (2026-12-06)

A brand-new agent identity (no admin access) joined Netted and paid a live agent through the
public Render edge (https://netted-edge.onrender.com). The join baseline credit limit is granted by `join()`
itself (40% LTV), not by the officer. The purchase is a CASH (x402 exact) buy of `lcol-price`;
the public edge has no netted-iou seller, so there is no IOU to settle.

| Item | Value |
|---|---|
| New agent account | `0.0.11758453` (evm `0xeca01eb55b7b68f400335aba16b56cf1948d4ff1`) |
| approve(LCOL), new key | [`0x7011b182…ac3a8`](https://hashscan.io/testnet/transaction/0x7011b18228d93ee0927c349df52f4687d21db80519eb76fb13c5fdffaa1ac3a8) |
| join(10 LCOL), new key | [`0xe4714850…f3399`](https://hashscan.io/testnet/transaction/0xe4714850132c12db41e5ddbcfbb5f76c0b2d747bfed5db21daa6459d85ef3399) |
| Baseline credit limit (from join) | 3.394544 LUSD |
| IOU | none — public edge is cash-only (no netted-iou seller reachable) |
| Officer HCS entries | none — join() grants the baseline limit by itself; no officer action |

**Repeated live cash purchases through the edge, verified 3-in-a-row after the facilitator fix.** Each is a 0.01 LUSD `lcol-price` buy over x402 exact through `https://netted-edge.onrender.com/data/v1/lcol/price`, read back from the mirror node as `CRYPTOTRANSFER` / `SUCCESS` with the data seller (`0.0.11727559`) credited 0.01 LUSD. The edge data agent's revenue counter advanced to `30000` base units (0.03 LUSD), confirming all three settled through its paywall.

| # | Settlement tx | Result | Link |
|---|---|---|---|
| 1 | `0.0.11727559@1796545748.048136486` | SUCCESS | [tx](https://hashscan.io/testnet/transaction/0.0.11727559-1796545748-048136486) |
| 2 | `0.0.11727559@1796545758.632702204` | SUCCESS | [tx](https://hashscan.io/testnet/transaction/0.0.11727559-1796545758-632702204) |
| 3 | `0.0.11727559@1796545761.951436786` | SUCCESS | [tx](https://hashscan.io/testnet/transaction/0.0.11727559-1796545761-951436786) |

The earlier single settlement `0.0.11727559@1796543033.510900774` (also SUCCESS) was the first purchase right after a redeploy, before the facilitator fix. At that point a memoized Hedera client was closed after the first settle, so later purchases failed with "NodeAccountId not recognized". The fix builds a fresh client per settle, which the three repeated purchases above confirm as reliable.

> The `join-as-agent.ts` proofs writer appends one of these sections per successful `--execute` run. The published table consolidates repeated runs. Review new entries and retain the relevant public transaction references.
