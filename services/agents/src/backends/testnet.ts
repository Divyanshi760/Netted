import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client, PrivateKey, TransferTransaction } from '@hashgraph/sdk';
import { fleetCatalog, customerAndData, withRpcRetry, type Config } from '@netted/shared';
import { nettedAbi } from '@netted/shared/abis/Netted';
import { createPublicClient, createWalletClient, erc20Abi, http, isAddressEqual, parseEventLogs, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';
import type { AgentAccount, Backend, IOUState, IOUView, MemberStatus, MemberView } from './types.js';

const statuses: MemberStatus[] = ['None', 'Active', 'AtRisk', 'InDefault', 'Exited'];
const states: IOUState[] = ['None', 'Open', 'Settled', 'Cleared', 'Defaulted', 'Cancelled', 'WrittenOff'];
// Shape of one IOU / member as the netted-agent /ledger endpoint serializes them (bigints as strings).
type LedgerIou = Record<'id' | 'original' | 'remaining', string> & Record<'createdAt' | 'dueAt' | 'defaultedAt' | 'state', number>
  & { debtor: Address; creditor: Address; refHash: Hex; released: boolean; senior: boolean };
type LedgerMember = { address: Address; status: number; joinedAt: number } & Record<'deposit' | 'creditLimit' | 'outstanding' | 'settledVolume', string>;

export function createTestnetBackend(config: Config) {
  const contract = config.NETTED_CONTRACT as Address | undefined;
  const asset = config.LUSD_EVM as Address | undefined;
  if (!contract || !asset || !config.LUSD_TOKEN_ID) throw new Error('Set NETTED_CONTRACT, LUSD_EVM, and LUSD_TOKEN_ID');
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const records = JSON.parse(readFileSync(resolve(root, config.AGENT_KEYS_FILE), 'utf8')) as Record<string, AgentAccount>;
  const byLabel = new Map<string, AgentAccount>([...fleetCatalog, ...customerAndData].flatMap(({ account, label }) =>
    records[account] ? [[label, records[account]] as const] : []));
  const byAddress = (address: Address) => [...byLabel.values()].find((agent) => isAddressEqual(agent.evm, address));
  const chain = { chain: hederaTestnet, transport: http(config.HEDERA_RPC_URL, { timeout: 8000, retryCount: 0 }) };
  const client = withRpcRetry(createPublicClient(chain));
  const read = { address: contract, abi: nettedAbi } as const;

  // Prefer the netted-agent indexer's cached projection so planning does not re-page the contract for
  // every nested purchase. A short cache collapses a report's many reads into one fetch per second;
  // the contract stays the authority (issueIOU re-checks credit), so brief staleness is harmless.
  let ledgerCache: { at: number; value: Promise<{ members: LedgerMember[]; ious: LedgerIou[] }> } | undefined;
  function ledger() {
    if (ledgerCache && Date.now() - ledgerCache.at < 1_000) return ledgerCache.value;
    const value = (async () => {
      const response = await fetch(new URL('/ledger', config.NETTED_AGENT_URL), { signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error(`ledger HTTP ${response.status}`);
      return response.json() as Promise<{ members: LedgerMember[]; ious: LedgerIou[] }>;
    })();
    ledgerCache = { at: Date.now(), value };
    value.catch(() => { if (ledgerCache?.value === value) ledgerCache = undefined; });
    return value;
  }
  const mapIou = (iou: LedgerIou): IOUView => ({
    id: BigInt(iou.id), debtor: iou.debtor, creditor: iou.creditor, original: BigInt(iou.original), remaining: BigInt(iou.remaining),
    createdAt: Number(iou.createdAt), dueAt: Number(iou.dueAt), defaultedAt: Number(iou.defaultedAt),
    state: states[iou.state], refHash: iou.refHash, released: iou.released, senior: iou.senior,
  });
  // Skew-safe fallback: pin one block so iouCount and getIOUs read the same state (no InvalidAmount),
  // and clamp defensively if the pinned count still disagrees.
  async function pageIOUsFromContract(): Promise<IOUView[]> {
    const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
    let count = await client.readContract({ ...read, blockNumber, functionName: 'iouCount' });
    const ious: IOUView[] = [];
    for (let id = 1n; id <= count; id += 200n) {
      let end = id + 199n < count ? id + 199n : count;
      let page;
      try {
        page = await client.readContract({ ...read, blockNumber, functionName: 'getIOUs', args: [id, end] });
      } catch (error) {
        if (!String(error).includes('InvalidAmount')) throw error;
        count = await client.readContract({ ...read, blockNumber, functionName: 'iouCount' });
        if (count < id) break;
        end = id + 199n < count ? id + 199n : count;
        page = await client.readContract({ ...read, blockNumber, functionName: 'getIOUs', args: [id, end] });
      }
      ious.push(...page.map((iou) => ({ ...iou, state: states[iou.state], dueAt: Number(iou.dueAt), createdAt: Number(iou.createdAt), defaultedAt: Number(iou.defaultedAt) })));
    }
    return ious;
  }
  let queue: Promise<unknown> = Promise.resolve();
  let last = 0;
  function queued<T>(operation: () => Promise<T>) {
    const next = queue.then(async () => {
      await sleep(Math.max(0, 250 - (Date.now() - last)));
      last = Date.now();
      return operation();
    });
    queue = next.catch(() => {});
    return next;
  }
  function write(address: Address, action: (wallet: ReturnType<typeof signer>) => Promise<Hex>) {
    return queued(async () => {
      const hash = await action(signer(address));
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 25_000 });
      if (receipt.status !== 'success') throw new Error(`Transaction reverted: ${hash}`);
      return receipt;
    });
  }
  function signer(address: Address) {
    const stored = byAddress(address);
    if (!stored) throw new Error('No local signer for this address');
    const account = privateKeyToAccount(stored.privateKey);
    if (!isAddressEqual(account.address, address)) throw new Error('Signer address mismatch');
    return createWalletClient({ ...chain, account });
  }
  async function nativeTransfer(from: Pick<AgentAccount, 'accountId' | 'privateKey'>, to: Pick<AgentAccount, 'accountId'>, amount: bigint) {
    const native = Client.forTestnet().setOperator(from.accountId, PrivateKey.fromStringECDSA(from.privateKey.replace(/^0x/i, '')))
      .setMaxAttempts(2).setRequestTimeout(15000);
    try {
      const transaction = await new TransferTransaction()
        .addTokenTransfer(config.LUSD_TOKEN_ID!, from.accountId, -amount)
        .addTokenTransfer(config.LUSD_TOKEN_ID!, to.accountId, amount).execute(native);
      const receipt = await transaction.getReceipt(native);
      if (receipt.status.toString() !== 'SUCCESS') throw new Error(receipt.status.toString());
      return { hash: `0x${Buffer.from(transaction.transactionHash).toString('hex')}` as Hex };
    } finally { native.close(); }
  }
  const unsupported = () => { throw new Error('Operation belongs to the fleet provisioning or arbitrage service'); };
  const backend: Backend = {
    now: () => Math.floor(Date.now() / 1000),
    async getMember(address): Promise<MemberView> {
      const indexed = await ledger().then((l) => l.members.find((member) => isAddressEqual(member.address, address))).catch(() => undefined);
      if (indexed) {
        return {
          status: statuses[indexed.status], joinedAt: indexed.joinedAt, deposit: BigInt(indexed.deposit),
          creditLimit: BigInt(indexed.creditLimit), outstanding: BigInt(indexed.outstanding), settledVolume: BigInt(indexed.settledVolume),
        };
      }
      const member = await client.readContract({ ...read, functionName: 'getMember', args: [address] });
      return { ...member, status: statuses[member.status], joinedAt: Number(member.joinedAt) };
    },
    async getIOUs(): Promise<IOUView[]> {
      try {
        return (await ledger()).ious.map(mapIou);
      } catch {
        return pageIOUsFromContract();
      }
    },
    lusdBalance: (address) => client.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
    spot: () => client.readContract({ ...read, functionName: 'collateralPrice' }),
    async join(address, amount) {
      return { hash: (await write(address, (wallet) => wallet.writeContract({ ...read, functionName: 'join', args: [amount], gas: 1_800_000n }))).transactionHash };
    },
    async issueIOU(auth, signature) {
      const receipt = await write(auth.creditor, (wallet) => wallet.writeContract({ ...read, functionName: 'issueIOU', args: [auth, signature], gas: 1_200_000n }));
      const issued = parseEventLogs({ abi: nettedAbi, eventName: 'IOUIssued', logs: receipt.logs }).find((log) => isAddressEqual(log.address, contract) && log.args.refHash === auth.refHash);
      if (!issued) throw new Error('Missing IOUIssued event');
      return { hash: receipt.transactionHash, iouId: issued.args.id };
    },
    async cancelIOU(creditor, id) {
      return { hash: (await write(creditor, (wallet) => wallet.writeContract({ ...read, functionName: 'cancelIOU', args: [id], gas: 1_000_000n }))).transactionHash };
    },
    async settle(debtor, id, amount) {
      return { hash: (await write(debtor, (wallet) => wallet.writeContract({ ...read, functionName: 'settle', args: [id, amount], gas: 1_500_000n }))).transactionHash };
    },
    async transferLusd(from, to, amount) {
      const sender = byAddress(from);
      const recipient = byAddress(to);
      if (!sender || !recipient) throw new Error('Missing Hedera account');
      return queued(() => nativeTransfer(sender, recipient, amount));
    },
    swap: unsupported,
    createAgentAccount: unsupported,
  };

  async function resetBalances() {
    const book = await backend.getIOUs();
    if (book.some((iou) => ['Open', 'Defaulted'].includes(iou.state) && iou.remaining > 0n)) {
      throw new Error('Settle or resolve outstanding testnet IOUs before reset');
    }
    if (!config.DEPLOYER_ACCOUNT_ID || !config.DEPLOYER_KEY) throw new Error('Deployer account is needed for testnet balance reset');
    const treasury = { accountId: config.DEPLOYER_ACCOUNT_ID, privateKey: config.DEPLOYER_KEY as Hex };
    const targets = [...fleetCatalog, ...customerAndData].filter(({ label }) => label !== 'data');
    const amounts = await Promise.all(targets.map(async ({ label, cash }) => {
      const agent = byLabel.get(label);
      if (!agent) throw new Error(`Missing fleet account: ${label}`);
      const balance = await backend.lusdBalance(agent.evm);
      const target = BigInt(cash) * 1_000_000n;
      return { agent, delta: target - balance };
    }));
    for (const { agent, delta } of amounts) {
      if (delta < 0n) await queued(() => nativeTransfer(agent, treasury, -delta));
      if (delta > 0n) await queued(() => nativeTransfer(treasury, agent, delta));
    }
  }
  // Report fleet accounts whose HBAR is below the floor. Sellers pay issueIOU gas (05), so a drained
  // account fails mid-report and looks like a cascade bug; the scenario preflight refuses to start instead.
  async function lowHbarAgents(floorHbar: number) {
    const floor = BigInt(Math.round(floorHbar * 1e8));
    const labels = [...fleetCatalog.map(({ label }) => label), 'market'];
    const checks = await Promise.all(labels.map(async (label) => {
      const agent = byLabel.get(label);
      if (!agent) return null;
      const response = await fetch(new URL(`/api/v1/accounts/${agent.accountId}`, config.HEDERA_MIRROR_URL), { signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error(`Mirror account query for ${label} returned HTTP ${response.status}`);
      const body = await response.json() as { balance?: { balance?: number } };
      const tinybar = BigInt(body.balance?.balance ?? 0);
      return tinybar < floor ? { label, accountId: agent.accountId, hbar: Number(tinybar) / 1e8 } : null;
    }));
    return checks.filter((entry): entry is { label: string; accountId: string; hbar: number } => entry !== null);
  }

  return { backend, contract, asset, account: (label: string) => byLabel.get(label), resetBalances, lowHbarAgents };
}
