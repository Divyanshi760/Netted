import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createPublicClient, formatUnits, http, isAddressEqual, parseEventLogs } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { normalize } from 'viem/ens';
import { COIN_TYPE, createEnsFleetDirectory, ENS_KEYS, ENS_SEPOLIA } from '../packages/shared/dist/index.js';
import { buyOnCredit, createCreditSeller } from '../packages/x402-iou/dist/index.js';
import type { makeTestnet, Member } from './testnet.js';

export async function prepareAnalysisPurchase(testnet: ReturnType<typeof makeTestnet>, buyer: Member) {
  const { env, agents, asset, contract, publicClient, read, wallet } = testnet;
  assert.ok(env.SEPOLIA_RPC_URL, 'SEPOLIA_RPC_URL is required');
  const parent = env.ENS_PARENT || 'netted.eth';
  const client = createPublicClient({ chain: sepolia, cacheTime: 0, transport: http(env.SEPOLIA_RPC_URL) });
  const directory = createEnsFleetDirectory({ client, parent });
  const fleet = await directory.members();
  const identity = fleet.find((entry) => isAddressEqual(entry.evm, buyer.evm));
  const sellers = await directory.sellersOf('analysis');
  const seller = sellers.find((candidate) => candidate.schemes.includes('netted-iou') &&
    !isAddressEqual(candidate.evm, buyer.evm) && Object.values(agents).some((agent) => isAddressEqual(agent.evm, candidate.evm)));
  if (!identity) throw new Error('Buyer missing from the ENS fleet');
  if (!seller) throw new Error('No analysis seller accepting Netted IOUs in the ENS fleet');
  const buyerEns = identity.name;
  const selectedSeller = seller;
  const creditor = Object.values(agents).find((agent) => isAddressEqual(agent.evm, seller.evm))!;
  const reportedContract = await publicClient.readContract({ ...read, functionName: 'selfAddress' });
  assert.ok(isAddressEqual(reportedContract, contract));

  async function purchase(price: bigint) {
    const spot = await publicClient.readContract({ ...read, functionName: 'collateralPrice' });
    const result = `Netted's collateral pool quotes ${formatUnits(spot, 6)} LUSD per LCOL.`;
    let sellerHandler: ReturnType<typeof createCreditSeller>;
    const server = createServer(async (req, res) => {
      try {
        const request = new Request(new URL(req.url ?? '/', url), { method: req.method, headers: req.headers as Record<string, string> });
        const response = await sellerHandler(request);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(await response.text());
      } catch {
        res.writeHead(503).end();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const bound = server.address();
    assert.ok(bound && typeof bound !== 'string');
    const url = `http://127.0.0.1:${bound.port}/agents/${selectedSeller.label}/services/analysis`;
    sellerHandler = createCreditSeller({
      url, name: selectedSeller.name, seller: selectedSeller.evm, contract, asset, price,
      product: { service: 'analysis', result },
      async resolveBuyer(name) {
        const normalized = normalize(name);
        const suffix = `.${normalize(parent)}`;
        if (!normalized.endsWith(suffix) || normalized.slice(0, -suffix.length).includes('.')) {
          return { address: null, status: null };
        }
        const resolver = { name: normalized, universalResolverAddress: ENS_SEPOLIA.universalResolver };
        const [address, status] = await Promise.all([
          client.getEnsAddress({ ...resolver, coinType: BigInt(COIN_TYPE.hederaEvm) }),
          client.getEnsText({ ...resolver, key: ENS_KEYS.status }),
        ]);
        return { address, status };
      },
      availableCredit: (address) => publicClient.readContract({ ...read, functionName: 'availableCredit', args: [address] }),
      async issue(auth, signature) {
        const hash = await wallet(creditor.privateKey).writeContract({ ...read, functionName: 'issueIOU', args: [auth, signature], gas: 1_200_000n });
        const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 20_000 });
        assert.equal(receipt.status, 'success');
        const issued = parseEventLogs({ abi: read.abi, logs: receipt.logs, eventName: 'IOUIssued' })
          .find((log) => isAddressEqual(log.address, contract) && log.args.refHash === auth.refHash);
        assert.ok(issued);
        return { id: issued.args.id, hash };
      },
    });
    try {
      const { response, receipt } = await buyOnCredit(url, {
        buyer: privateKeyToAccount(buyer.privateKey), buyerEns, seller: selectedSeller, contract, asset, maxPrice: price,
      });
      assert.deepEqual(await response.json(), { service: 'analysis', result });
      console.log(`x402 purchase: ${buyerEns} → ${selectedSeller.name}, IOU ${receipt.iouId}, transaction ${receipt.transaction}`);
      return { id: BigInt(receipt.iouId), hash: receipt.transaction, buyerEns, sellerEns: selectedSeller.name };
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }

  return { creditor, purchase };
}
