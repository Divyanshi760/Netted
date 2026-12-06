/**
 * join-as-agent.ts — one-command onboarding of a fresh OUTSIDE agent.
 *
 * Proves that a brand-new agent identity, created here with no admin access, can join Netted
 * (getting the baseline credit limit `join()` grants by itself) and then transact through the
 * PUBLIC Render edge. This is the recorded "usable by others" proof. It is operator-run, not
 * self-serve, because LCOL and LUSD are issued by us.
 *
 *   node --import tsx scripts/join-as-agent.ts                 # DRY RUN (default; no transactions)
 *   node --import tsx scripts/join-as-agent.ts --label alice   # name the new agent (default: outsider)
 *   node --import tsx scripts/join-as-agent.ts --execute       # actually run (ONLY after you say go)
 *
 * TWO PHASES, with a hard boundary (this is what makes the proof honest):
 *   A. OPERATOR phase — uses the treasury key (DEPLOYER_*) ONLY to: create a fresh Hedera testnet
 *      account, fund it with a little HBAR for its own gas, auto-associate LCOL + LUSD, and send it
 *      LCOL (collateral) and LUSD (cash). Never touches the owner, ENS-relay or officer keys.
 *   B. OUTSIDE-AGENT phase — uses ONLY the new agent's key and PUBLIC_EDGE_URL. It approves + joins,
 *      discovers the data agent (public agent card + ENS), and buys through the Render edge. It
 *      imports no internal/officer/relay code, never calls /internal, never uses INTERNAL_SECRET,
 *      and refuses to run if any operator secret is present in its environment.
 *
 * ── WHAT THE AGENT CAN BUY ─────────────────────────────────────────────────────────────────────
 * The public edge serves exactly ONE purchasable product: GET /data/v1/lcol/price, sold by the data
 * agent under the x402 EXACT (cash) scheme. There is NO netted-iou (credit) seller reachable on the
 * public edge, so a credit purchase that produces a settling IOU cannot run end-to-end through it.
 * This script therefore buys lcol-price for CASH and says so plainly. The join still proves credit
 * CAPACITY (the on-chain baseline limit). It does NOT fake an IOU.
 * ─────────────────────────────────────────────────────────────────────────────────────────────────
 *
 * Secrets: the new agent's private key is generated here and written ONLY to
 * data/outside-agents/<label>.json (mode 0600; data/ is gitignored). It is never printed or logged.
 */
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readRootEnv } from './env.js';

// ───────────────────────────── constants (small fixed amounts) ─────────────────────────────
export const DEPOSIT_LCOL = 10n * 10n ** 8n;    // 10 LCOL collateral (8 decimals)
export const CASH_LUSD = 1n * 10n ** 6n;        // 1 LUSD spending cash (6 decimals)
export const HBAR_FUND = 12;                     // HBAR for the new agent's approve+join gas
export const PURCHASE_MAX_LUSD = 5n * 10n ** 4n; // 0.05 LUSD cap for the lcol-price buy (actual ~0.01)
const PURCHASE_RETRIES = 3;      // attempts for the edge purchase (retry only on a transient settle failure)
const PURCHASE_RETRY_MS = 3_000; // spacing between attempts; each attempt builds a fresh payload (fresh validStart)
const APPROVE_GAS = 1_200_000n;
const JOIN_GAS = 1_800_000n;
const DATA_SERVICE = 'lcol-price';
const DATA_PATH = '/lcol/price';                 // appended to the ENS x402 base (…/data/v1)
const PURCHASE_SCHEME = 'exact (cash)';          // NOT netted-iou: no credit seller on the public edge
const DEFAULT_LABEL = 'outsider';

// Ports to report for the single-writer check. 4005 (relay) and 4004 (officer) MUST be clear.
const WATCH_PORTS = [4001, 4002, 4003, 4004, 4005, 4013] as const;
const WRITER_PORTS = new Set([4004, 4005]); // netted-agent (officer) and ens-relay — second writers

// Operator secrets and the internal secret. Phase B refuses to run if any is in its environment.
export const PRIVILEGED_ENV = [
  'DEPLOYER_KEY', 'NETTED_AGENT_KEY', 'SEPOLIA_OWNER_KEY',
  'SOLVER_A_KEY', 'SOLVER_B_KEY', 'DATA_AGENT_KEY', 'INTERNAL_SECRET',
] as const;

// ───────────────────────────── pure helpers (unit-tested) ─────────────────────────────
export interface PublicConfig {
  contract: string;
  lusdEvm: string;
  lusdTokenId: string;    // Hedera token id (0.0.x) — the x402 Hedera `exact` scheme's `asset`
  lcolEvm: string;
  edgeUrl: string;        // trailing slash stripped
  rpcUrl: string;         // Hedera JSON-RPC relay
  mirrorUrl: string;      // Hedera mirror node
  sepoliaRpcUrl?: string; // for ENS discovery (optional)
  ensParent: string;
}

/** Public, key-free config for phase B. Throws if a required public value is missing. */
export function buildPublicConfig(env: Record<string, string | undefined>): PublicConfig {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`Set ${name} in the root .env`);
    return value;
  };
  return {
    contract: required('NETTED_CONTRACT'),
    lusdEvm: required('LUSD_EVM'),
    lusdTokenId: required('LUSD_TOKEN_ID'),
    lcolEvm: required('LCOL_EVM'),
    edgeUrl: required('PUBLIC_EDGE_URL').replace(/\/+$/, ''),
    rpcUrl: env.HEDERA_RPC_URL || 'https://testnet.hashio.io/api',
    mirrorUrl: env.HEDERA_MIRROR_URL || 'https://testnet.mirrornode.hedera.com',
    sepoliaRpcUrl: env.SEPOLIA_RPC_URL || undefined,
    ensParent: env.ENS_PARENT || 'netted.eth',
  };
}

/** Phase-B guard: refuse to run with any operator secret or INTERNAL_SECRET in the environment. */
export function assertPhaseBEnv(env: Record<string, string | undefined>): void {
  const present = PRIVILEGED_ENV.filter((name) => (env[name] ?? '').length > 0);
  if (present.length) {
    throw new Error(
      `Phase B refuses to run: privileged env present (${present.join(', ')}). ` +
      `The outside-agent phase must not see operator keys or INTERNAL_SECRET. ` +
      `Unset them in this shell (they belong only in the .env file that phase A reads).`,
    );
  }
}

export interface Args { label: string; execute: boolean; }

export function parseArgs(argv: string[]): Args {
  let label = DEFAULT_LABEL;
  let execute = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--execute' || arg === '--go') execute = true;
    else if (arg === '--dry-run') execute = false;
    else if (arg === '--label') label = argv[++i] ?? '';
    else if (arg.startsWith('--label=')) label = arg.slice('--label='.length);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(label)) {
    throw new Error(`Invalid --label "${label}" (use lowercase letters, digits and hyphens)`);
  }
  return { label, execute };
}

/** Baseline credit `join()` grants itself: deposit value × baseLtvBps. Pure; for the dry-run preview. */
export function estimateBaselineCredit(depositLcol: bigint, spotLusdPerLcol: bigint, baseLtvBps: bigint): bigint {
  const valueLusd = (depositLcol * spotLusdPerLcol) / 10n ** 8n; // LCOL has 8 decimals
  return (valueLusd * baseLtvBps) / 10_000n;
}

/** Minimal base-unit formatter (keeps this module dependency-free for tests). */
export function formatUnits(value: bigint, decimals: number): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const frac = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

// ───────────────────────────── outside-agent record file ─────────────────────────────
export interface OutsideAgentRecord {
  label: string;
  role: 'outside-agent';
  accountId: string;
  evm: `0x${string}`;
  privateKey: `0x${string}`; // never printed; written only to the 0600 file below
  createdAt: string;
  funded?: boolean;
  joined?: boolean;
  creditLimit?: string;
  purchaseTx?: string;
}

function recordPath(label: string): URL {
  return new URL(`../data/outside-agents/${label}.json`, import.meta.url);
}

function loadRecord(label: string): OutsideAgentRecord | null {
  try {
    return JSON.parse(readFileSync(recordPath(label), 'utf8')) as OutsideAgentRecord;
  } catch {
    return null;
  }
}

function saveRecord(record: OutsideAgentRecord): void {
  mkdirSync(new URL('../data/outside-agents/', import.meta.url), { recursive: true });
  const tmp = new URL(`../data/outside-agents/.${record.label}.${randomUUID()}`, import.meta.url);
  writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, recordPath(record.label));
}

// ───────────────────────────── read-only probes (no keys, no writes) ─────────────────────────────
async function mirrorAccount(mirrorUrl: string, id: string): Promise<{ hbar: number; tokens: Record<string, bigint> }> {
  const res = await fetch(`${mirrorUrl}/api/v1/accounts/${id}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`mirror /accounts/${id} → HTTP ${res.status}`);
  const json = await res.json() as { balance?: { balance?: number; tokens?: { token_id: string; balance: number }[] } };
  const tokens: Record<string, bigint> = {};
  for (const t of json.balance?.tokens ?? []) tokens[t.token_id] = BigInt(t.balance);
  return { hbar: (json.balance?.balance ?? 0) / 1e8, tokens };
}

function lsofReport(): { lines: string[]; writersUp: number[] } {
  const args = ['-nP', '-sTCP:LISTEN', ...WATCH_PORTS.flatMap((p) => ['-iTCP:' + p])];
  let out = '';
  try {
    out = execFileSync('lsof', args, { encoding: 'utf8' });
  } catch (error) {
    // lsof exits non-zero when nothing matches — that's the clear-ports case.
    const e = error as { status?: number; stdout?: string };
    if (e.status === 1) out = e.stdout ?? '';
    else return { lines: [`(lsof unavailable: ${(error as Error).message})`], writersUp: [] };
  }
  const lines = out.trim() ? out.trim().split('\n') : [];
  const writersUp = WATCH_PORTS.filter((p) => WRITER_PORTS.has(p) && new RegExp(`:${p}\\b`).test(out));
  return { lines, writersUp };
}

// ───────────────────────────── phase A: operator onboarding (treasury key) ─────────────────────────────
async function operatorPhase(label: string, fileEnv: Record<string, string | undefined>): Promise<OutsideAgentRecord> {
  const {
    AccountCreateTransaction, AccountId, Client, Hbar, PrivateKey, Status, TokenId, TransferTransaction,
  } = await import('@hashgraph/sdk');

  for (const name of ['DEPLOYER_ACCOUNT_ID', 'DEPLOYER_KEY', 'LCOL_TOKEN_ID', 'LUSD_TOKEN_ID']) {
    if (!fileEnv[name]) throw new Error(`Set ${name} in the root .env`);
  }
  const deployer = AccountId.fromString(fileEnv.DEPLOYER_ACCOUNT_ID!);
  const deployerKey = PrivateKey.fromStringECDSA(fileEnv.DEPLOYER_KEY!.replace(/^0x/i, ''));
  const lcolToken = TokenId.fromString(fileEnv.LCOL_TOKEN_ID!);
  const lusdToken = TokenId.fromString(fileEnv.LUSD_TOKEN_ID!);
  const client = Client.forTestnet().setOperator(deployer, deployerKey);

  let record = loadRecord(label);
  try {
    // 1. Create the fresh account (ECDSA + EVM alias, 2 auto-association slots for LCOL + LUSD).
    if (!record?.accountId) {
      const priv = PrivateKey.generateECDSA();
      const tx = await new AccountCreateTransaction()
        .setECDSAKeyWithAlias(priv)
        .setInitialBalance(new Hbar(HBAR_FUND))
        .setMaxAutomaticTokenAssociations(2)
        .freezeWith(client)
        .sign(priv);
      const receipt = await (await tx.execute(client)).getReceipt(client);
      if (receipt.status !== Status.Success || !receipt.accountId) throw new Error('account creation failed');
      record = {
        label, role: 'outside-agent',
        accountId: receipt.accountId.toString(),
        evm: `0x${priv.publicKey.toEvmAddress()}` as `0x${string}`,
        privateKey: `0x${priv.toStringRaw()}` as `0x${string}`,
        createdAt: new Date().toISOString(),
      };
      saveRecord(record);
      console.log(`  created account ${record.accountId}  evm ${record.evm}  (${HBAR_FUND} HBAR, 2 auto-assoc slots)`);
    } else {
      console.log(`  account ${record.accountId} already created — resuming`);
    }

    // 2. Fund LCOL (collateral) + LUSD (cash). The transfers also confirm the token associations.
    if (!record.funded) {
      const to = AccountId.fromString(record.accountId);
      const receipt = await (await new TransferTransaction()
        .addTokenTransfer(lcolToken, deployer, -Number(DEPOSIT_LCOL))
        .addTokenTransfer(lcolToken, to, Number(DEPOSIT_LCOL))
        .addTokenTransfer(lusdToken, deployer, -Number(CASH_LUSD))
        .addTokenTransfer(lusdToken, to, Number(CASH_LUSD))
        .execute(client)).getReceipt(client);
      if (receipt.status !== Status.Success) throw new Error('token funding failed');
      record.funded = true;
      saveRecord(record);
      console.log(`  funded ${formatUnits(DEPOSIT_LCOL, 8)} LCOL + ${formatUnits(CASH_LUSD, 6)} LUSD`);
    } else {
      console.log('  already funded — resuming');
    }
  } finally {
    client.close();
  }
  return record;
}

// ───────────────────────────── phase B: outside agent (new key + public edge ONLY) ─────────────────────────────
async function outsideAgentPhase(record: OutsideAgentRecord, cfg: PublicConfig): Promise<OutsideAgentRecord> {
  // Hard boundary: refuse if any operator secret / INTERNAL_SECRET leaked into this environment.
  assertPhaseBEnv(process.env);

  const { createPublicClient, createWalletClient, erc20Abi, getAddress, http } = await import('viem');
  const { privateKeyToAccount } = await import('viem/accounts');
  const { hederaTestnet, sepolia } = await import('viem/chains');
  const { nettedAbi } = await import('../packages/shared/abis/Netted.ts');

  const contract = getAddress(cfg.contract);
  const lcolEvm = getAddress(cfg.lcolEvm);
  const read = { address: contract, abi: nettedAbi } as const;
  const publicClient = createPublicClient({ chain: hederaTestnet, transport: http(cfg.rpcUrl) });
  const account = privateKeyToAccount(record.privateKey);
  const wallet = createWalletClient({ account, chain: hederaTestnet, transport: http(cfg.rpcUrl) });

  // 1. approve(LCOL) + join(deposit), signed by the NEW key only.
  let member = await publicClient.readContract({ ...read, functionName: 'getMember', args: [account.address] }) as { status: number; creditLimit: bigint };
  if (member.status !== 1) {
    const approveHash = await wallet.writeContract({ address: lcolEvm, abi: erc20Abi, functionName: 'approve', args: [contract, DEPOSIT_LCOL], gas: APPROVE_GAS });
    if ((await publicClient.waitForTransactionReceipt({ hash: approveHash })).status !== 'success') throw new Error('approve reverted');
    console.log(`  approve tx ${approveHash}`);
    const joinHash = await wallet.writeContract({ ...read, functionName: 'join', args: [DEPOSIT_LCOL], gas: JOIN_GAS });
    if ((await publicClient.waitForTransactionReceipt({ hash: joinHash })).status !== 'success') throw new Error('join reverted');
    record.joined = true;
    console.log(`  join tx ${joinHash}  https://hashscan.io/testnet/transaction/${joinHash}`);
    member = await publicClient.readContract({ ...read, functionName: 'getMember', args: [account.address] }) as { status: number; creditLimit: bigint };
  } else {
    record.joined = true;
    console.log('  already Active on-chain — resuming');
  }
  const avail = await publicClient.readContract({ ...read, functionName: 'availableCredit', args: [account.address] }) as bigint;
  record.creditLimit = member.creditLimit.toString();
  saveRecord(record);
  console.log(`  on-chain credit limit ${formatUnits(member.creditLimit, 6)} LUSD, available ${formatUnits(avail, 6)} LUSD`);
  console.log('  NOTE: this baseline limit is granted by join() itself (40% LTV), NOT approved by the officer.');

  // 2. Discover the data agent through the PUBLIC agent card, then resolve its payable endpoint via ENS.
  const cardUrl = `${cfg.edgeUrl}/data/.well-known/agent-card.json`;
  const cardRes = await fetch(cardUrl, { signal: AbortSignal.timeout(10_000) });
  if (!cardRes.ok) throw new Error(`public agent card ${cardUrl} → HTTP ${cardRes.status}`);
  const card = await cardRes.json() as { skills?: { id: string }[] };
  if (!card.skills?.some((s) => s.id === DATA_SERVICE)) {
    throw new Error(`public card does not advertise "${DATA_SERVICE}" — refusing to buy something it does not sell`);
  }
  console.log(`  discovered data agent via public card (${cardUrl}); advertises "${DATA_SERVICE}"`);

  let x402Base = `${cfg.edgeUrl}/data/v1`;
  let sellerAccount = '';
  if (cfg.sepoliaRpcUrl) {
    const { createEnsFleetDirectory } = await import('../packages/shared/src/fleet.ts');
    const sepoliaClient = createPublicClient({ chain: sepolia, cacheTime: 0, transport: http(cfg.sepoliaRpcUrl) });
    const dir = createEnsFleetDirectory({ client: sepoliaClient, parent: cfg.ensParent });
    const entry = await dir.resolve('data');
    if (entry?.x402Base) x402Base = entry.x402Base.replace(/\/+$/, '');
    if (entry?.hederaAccount) sellerAccount = entry.hederaAccount;
    console.log(`  ENS data.${cfg.ensParent}: x402=${x402Base} seller=${sellerAccount || '(none)'}`);
  }

  const purchaseUrl = new URL(`${x402Base}${DATA_PATH}`);
  if (purchaseUrl.origin !== new URL(cfg.edgeUrl).origin) {
    throw new Error(`purchase URL ${purchaseUrl.href} is not on the public edge ${cfg.edgeUrl} — refusing`);
  }
  if (!sellerAccount) {
    // Without ENS we cannot independently assert payTo; read it from the challenge and say so.
    const challenge = await fetch(purchaseUrl, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
    const { decodePaymentRequiredHeader, PAYMENT_REQUIRED_HEADER } = await import('../packages/x402-iou/dist/index.js');
    const header = challenge.headers.get(PAYMENT_REQUIRED_HEADER);
    if (challenge.status !== 402 || !header) throw new Error('could not read x402 challenge to learn the seller account');
    sellerAccount = decodePaymentRequiredHeader(header).accepts[0]?.payTo ?? '';
    console.log(`  no SEPOLIA_RPC_URL: took seller account ${sellerAccount} from the 402 challenge (not ENS-verified)`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(sellerAccount)) throw new Error(`invalid data seller account "${sellerAccount}"`);

  // 3. Buy lcol-price through the edge with the x402 EXACT (cash) scheme, signed by the NEW key.
  // Retry only on a transient settle failure ("transaction_failed"): the diagnostic proved the same
  // transfer settles, so a failure here is Render-path timing, and each attempt builds a fresh payload
  // (fresh validStart) — a clean retry, not a replay. Any other error throws immediately.
  const { createExactBuyer } = await import('../packages/x402-iou/dist/index.js');
  const buy = createExactBuyer({ accountId: record.accountId, key: record.privateKey, asset: cfg.lusdTokenId });
  let bought: { response: Response; amount: bigint; transaction: string } | undefined;
  for (let attempt = 1; attempt <= PURCHASE_RETRIES; attempt++) {
    try {
      bought = await buy(purchaseUrl, sellerAccount, PURCHASE_MAX_LUSD);
      if (attempt > 1) console.log(`  purchase succeeded on attempt ${attempt}/${PURCHASE_RETRIES}`);
      break;
    } catch (error) {
      const message = (error as Error).message;
      const transient = message.includes('transaction_failed');
      console.log(`  purchase attempt ${attempt}/${PURCHASE_RETRIES} failed: ${message}`);
      if (!transient || attempt === PURCHASE_RETRIES) throw error;
      await new Promise((r) => setTimeout(r, PURCHASE_RETRY_MS));
    }
  }
  const { response, amount, transaction } = bought!;
  const body = await response.json();
  record.purchaseTx = transaction;
  saveRecord(record);
  console.log(`  BOUGHT ${DATA_SERVICE} for ${formatUnits(amount, 6)} LUSD (${PURCHASE_SCHEME}) → settlement ${transaction}`);
  console.log(`  data response: ${JSON.stringify(body)}`);
  console.log('  NOTE: this is a CASH purchase. The public edge has no netted-iou seller, so there is no IOU to settle.');

  // Read the settlement back from the mirror node.
  try {
    const mirrorId = transaction.replace('@', '-').replace(/\.(\d+)$/, '-$1');
    const txRes = await fetch(`${cfg.mirrorUrl}/api/v1/transactions/${mirrorId}`, { signal: AbortSignal.timeout(10_000) });
    if (txRes.ok) {
      const tx = await txRes.json() as { transactions?: { result?: string; name?: string }[] };
      const t = tx.transactions?.[0];
      console.log(`  mirror settlement: result=${t?.result} type=${t?.name}`);
    }
  } catch { /* best-effort read-back */ }

  return record;
}

// ───────────────────────────── proofs writer (do NOT commit) ─────────────────────────────
function appendProofs(record: OutsideAgentRecord, cfg: PublicConfig): void {
  const proofsPath = new URL('../docs/PROOFS.md', import.meta.url);
  const now = new Date().toISOString().slice(0, 10);
  const hashscan = (h: string) => `https://hashscan.io/testnet/transaction/${h}`;
  const block = [
    ``,
    `## Outside-agent onboarding — ${record.label} (${now})`,
    ``,
    `A brand-new agent identity (no admin access) joined Netted and paid a live agent through the`,
    `public Render edge (${cfg.edgeUrl}). The join baseline credit limit is granted by \`join()\``,
    `itself (40% LTV), not by the officer. The purchase is a CASH (x402 exact) buy of \`${DATA_SERVICE}\`;`,
    `the public edge has no netted-iou seller, so there is no IOU to settle.`,
    ``,
    `| Item | Value |`,
    `|---|---|`,
    `| New agent account | \`${record.accountId}\` (evm \`${record.evm}\`) |`,
    `| Baseline credit limit (from join) | ${record.creditLimit ? formatUnits(BigInt(record.creditLimit), 6) + ' LUSD' : '—'} |`,
    `| ${DATA_SERVICE} purchase (x402 exact / cash) | \`${record.purchaseTx ?? '—'}\` |`,
    `| IOU | none — public edge is cash-only (no netted-iou seller reachable) |`,
    `| Officer HCS entries | none — join() grants the baseline limit by itself; no officer action |`,
    ``,
  ];
  // join/approve tx hashes are printed to the console during the run (they are EVM hashes, not stored
  // in the record); paste them into the purchase row's neighbours by hand if you want them in the table.
  if (record.purchaseTx) block.splice(-1, 0, `| ${DATA_SERVICE} on HashScan | ${/^0x/.test(record.purchaseTx) ? hashscan(record.purchaseTx) : '(see mirror transaction id above)'} |`);
  const existing = (() => { try { return readFileSync(proofsPath, 'utf8'); } catch { return ''; } })();
  writeFileSync(proofsPath, existing + block.join('\n'));
  console.log(`\nAppended proof rows to docs/PROOFS.md (NOT committed). Review before committing.`);
}

// ───────────────────────────── dry run ─────────────────────────────
async function dryRun(args: Args, fileEnv: Record<string, string | undefined>, cfg: PublicConfig): Promise<void> {
  const existing = loadRecord(args.label);
  console.log('================ join-as-agent — DRY RUN (no transactions) ================\n');
  console.log(`Label:            ${args.label}`);
  console.log(`Record file:      data/outside-agents/${args.label}.json  (mode 0600, data/ is gitignored)`);
  console.log(existing ? `                  EXISTS → a real run would RESUME (account ${existing.accountId})` : `                  (not present → a real run creates a fresh agent)`);
  console.log(`\n--- amounts (constants) ---`);
  console.log(`  HBAR to new agent:   ${HBAR_FUND} HBAR (its own approve+join gas)`);
  console.log(`  LCOL collateral:     ${formatUnits(DEPOSIT_LCOL, 8)} LCOL`);
  console.log(`  LUSD cash:           ${formatUnits(CASH_LUSD, 6)} LUSD`);
  console.log(`  purchase cap:        ${formatUnits(PURCHASE_MAX_LUSD, 6)} LUSD (actual lcol-price ~0.01)`);

  console.log(`\n--- plan: who signs each step ---`);
  console.log(`  A1 create account         signed by TREASURY (DEPLOYER_KEY)`);
  console.log(`  A2 fund LCOL+LUSD         signed by TREASURY (DEPLOYER_KEY)  [auto-associates both tokens]`);
  console.log(`  B1 approve(LCOL)          signed by NEW AGENT key`);
  console.log(`  B2 join(${formatUnits(DEPOSIT_LCOL, 8)} LCOL)        signed by NEW AGENT key  → baseline credit from join(), not the officer`);
  console.log(`  B3 buy ${DATA_SERVICE}         signed by NEW AGENT key  (x402 ${PURCHASE_SCHEME})`);

  console.log(`\n--- public endpoints phase B will call (edge only) ---`);
  console.log(`  GET  ${cfg.edgeUrl}/agent/health                         (preflight)`);
  console.log(`  GET  ${cfg.edgeUrl}/data/.well-known/agent-card.json     (discovery)`);
  console.log(`  GET  ${cfg.edgeUrl}/data/v1${DATA_PATH}                       (x402 exact purchase, asset=${cfg.lusdTokenId})`);
  console.log(`  ENS  data.${cfg.ensParent} on Sepolia ${cfg.sepoliaRpcUrl ? '(x402 endpoint + seller account)' : '(SKIPPED — no SEPOLIA_RPC_URL; seller read from 402 challenge)'}`);

  console.log(`\n--- files written ---`);
  console.log(`  data/outside-agents/${args.label}.json   (new agent record incl. its private key; never printed)`);
  console.log(`  docs/PROOFS.md                           (appended rows; NOT committed)`);

  console.log(`\n--- scheme notice ---`);
  console.log(`  The public edge sells ONLY ${DATA_SERVICE}, under the x402 EXACT (cash) scheme.`);
  console.log(`  There is NO netted-iou (credit) seller reachable publicly, so this flow produces NO IOU.`);
  console.log(`  join() still proves credit CAPACITY (the on-chain baseline limit). No IOU is faked.`);

  // single-writer check
  console.log(`\n--- single-writer check (lsof) ---`);
  const { lines, writersUp } = lsofReport();
  if (lines.length === 0) console.log('  no listeners on 4001-4005/4013 — clear');
  else for (const l of lines) console.log('  ' + l);
  if (writersUp.length) console.log(`  ⚠ WRITER(S) UP on ${writersUp.join(', ')} (4004 officer / 4005 relay) — a real run will REFUSE until these stop`);
  else console.log('  no officer (4004) or relay (4005) writer up — OK for a real run');

  // preflight reads (no transactions)
  console.log(`\n--- preflight reads ---`);
  try {
    const health = await fetch(`${cfg.edgeUrl}/agent/health`, { signal: AbortSignal.timeout(10_000) });
    console.log(`  edge /agent/health → HTTP ${health.status}${health.ok ? ' ✓' : ' ✗ (must be 200 before a real run)'}`);
  } catch (e) { console.log(`  edge /agent/health → unreachable (${(e as Error).message})`); }

  try {
    const bal = await mirrorAccount(cfg.mirrorUrl, fileEnv.DEPLOYER_ACCOUNT_ID!);
    const lcol = bal.tokens[fileEnv.LCOL_TOKEN_ID ?? ''] ?? 0n;
    const lusd = bal.tokens[fileEnv.LUSD_TOKEN_ID ?? ''] ?? 0n;
    const ok = (cond: boolean) => cond ? '✓' : '✗';
    console.log(`  treasury ${fileEnv.DEPLOYER_ACCOUNT_ID}: ${bal.hbar.toFixed(2)} HBAR ${ok(bal.hbar >= HBAR_FUND + 2)}, ` +
      `${formatUnits(lcol, 8)} LCOL ${ok(lcol >= DEPOSIT_LCOL)}, ${formatUnits(lusd, 6)} LUSD ${ok(lusd >= CASH_LUSD)}`);
  } catch (e) { console.log(`  treasury balances → unavailable (${(e as Error).message})`); }

  try {
    const { createPublicClient, getAddress, http } = await import('viem');
    const { hederaTestnet } = await import('viem/chains');
    const { nettedAbi } = await import('../packages/shared/abis/Netted.ts');
    const pc = createPublicClient({ chain: hederaTestnet, transport: http(cfg.rpcUrl) });
    const read = { address: getAddress(cfg.contract), abi: nettedAbi } as const;
    const spot = await pc.readContract({ ...read, functionName: 'collateralPrice' }) as bigint;
    const params = await pc.readContract({ ...read, functionName: 'params' }) as Record<string, unknown> & unknown[];
    const baseLtv = BigInt((params.baseLtvBps ?? params[0]) as string | number | bigint);
    const credit = estimateBaselineCredit(DEPOSIT_LCOL, spot, baseLtv);
    console.log(`  estimated baseline credit from join(): ${formatUnits(credit, 6)} LUSD ` +
      `(${formatUnits(DEPOSIT_LCOL, 8)} LCOL × ${formatUnits(spot, 6)} LUSD/LCOL × ${Number(baseLtv) / 100}%)`);
  } catch (e) { console.log(`  baseline credit estimate → unavailable (${(e as Error).message})`); }

  console.log(`\nDRY RUN complete. No transactions were sent. Re-run with --execute (after "go") to run it.`);
}

// ───────────────────────────── main ─────────────────────────────
async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const fileEnv = readRootEnv();
  const cfg = buildPublicConfig(fileEnv);

  if (!args.execute) {
    await dryRun(args, fileEnv, cfg);
    return;
  }

  // EXECUTE path — refuse if a second writer (officer/relay) is up.
  const { writersUp } = lsofReport();
  if (writersUp.length) {
    throw new Error(`Refusing to execute: writer(s) up on ${writersUp.join(', ')} (4004 officer / 4005 relay). ` +
      `Stop them first (single-writer rule).`);
  }
  const health = await fetch(`${cfg.edgeUrl}/agent/health`, { signal: AbortSignal.timeout(10_000) });
  if (!health.ok) throw new Error(`edge /agent/health returned HTTP ${health.status} — aborting`);

  let record: OutsideAgentRecord | null = loadRecord(args.label);
  try {
    console.log(`\n== PHASE A (operator / treasury key) ==`);
    record = await operatorPhase(args.label, fileEnv);
    console.log(`\n== PHASE B (outside agent key + public edge only) ==`);
    record = await outsideAgentPhase(record, cfg);
    appendProofs(record, cfg);
    console.log(`\n✅ Done. Outside agent ${record.label} (${record.accountId}) joined and bought ${DATA_SERVICE} through the edge.`);
  } catch (error) {
    const id = record?.accountId ?? '(account not yet created)';
    console.error(`\n❌ FAILED during onboarding of "${args.label}". New account: ${id}`);
    console.error(`   Progress saved to data/outside-agents/${args.label}.json — re-run with the same --label to resume.`);
    console.error(`   Nothing is orphaned: the account id above is funded and reusable.`);
    throw error;
  }
}

// Only run when invoked directly (so the pure helpers can be unit-tested without side effects).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
