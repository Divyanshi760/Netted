import { buildGraph, greedyLong, greedyShort, validateClearing, type Reduction } from '@netted/graph';
import { IOU_AUTH_TYPES, NETTED_EIP712_NAME, NETTED_EIP712_VERSION } from '@netted/shared';
import { encodeAbiParameters, hashTypedData, keccak256, numberToHex, recoverAddress, toHex, zeroAddress, zeroHash, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { Backend, AgentAccount, IOUAuth, IOUState, IOUView, MemberStatus, MemberView, Token, TxRef } from '../types.js';
import { SimClock } from './simClock.js';
import { SimPool, SimRevert } from './simPool.js';
import { defaultParams, type SimParams } from './params.js';

const min = (a: bigint, b: bigint) => a < b ? a : b;
const bps = (amount: bigint, rate: bigint) => amount * rate / 10_000n;
const normalize = (address: Address): Address => address.toLowerCase() as Address;
const canTrade = (status: MemberStatus) => status === 'Active' || status === 'AtRisk';
const emptyMember = (): MemberView => ({ status: 'None', joinedAt: 0, deposit: 0n, creditLimit: 0n, outstanding: 0n, settledVolume: 0n });
const emptyIOU = (): IOUView => ({
  id: 0n, debtor: zeroAddress, creditor: zeroAddress, original: 0n, remaining: 0n, createdAt: 0, dueAt: 0,
  defaultedAt: 0, state: 'None', refHash: zeroHash, released: false, senior: false,
});
const emptyRound = () => ({ bestHash: zeroHash as Hex, bestScore: 0n, bestSolver: zeroAddress as Address, finalized: false });
const statusCode: Record<MemberStatus, number> = { None: 0, Active: 1, AtRisk: 2, InDefault: 3, Exited: 4 };
const reductionHash = (reds: Reduction[]) => keccak256(encodeAbiParameters([
  { type: 'tuple[]', components: [{ name: 'iouId', type: 'uint256' }, { name: 'amount', type: 'uint256' }] },
], [reds]));
const fail = (error: string): never => { throw new SimRevert(error); };
const DEFAULT_ADMIN_ROLE = zeroHash;
export const OFFICER_ROLE = keccak256(toHex('OFFICER_ROLE'));
export const LIQUIDATOR_ROLE = keccak256(toHex('LIQUIDATOR_ROLE'));

export interface SimEvent {
  name: string;
  timestamp: number;
  args: Readonly<Record<string, string | number | bigint | boolean>>;
}

interface SimOptions {
  clock?: SimClock;
  pool?: SimPool;
  admin?: Address;
  address?: Address;
  roundLength?: number;
  finalizeWindow?: number;
  gracePeriod?: number;
  params?: Partial<SimParams>;
  seed?: number;
  initialState?: { members: ReadonlyMap<Address, MemberView>; ious: IOUView[] };
}

export class SimLoop implements Backend {
  readonly clock: SimClock;
  readonly pool: SimPool;
  readonly address: Address;
  readonly admin: Address;
  readonly genesis: number;
  readonly roundLength: number;
  readonly finalizeWindow: number;
  readonly gracePeriod: number;
  readonly domain: { name: string; version: string; chainId: number; verifyingContract: Address };
  #params: SimParams;
  #seed: number;
  #accounts = new Map<string, AgentAccount>();
  #members = new Map<Address, MemberView>();
  #ious = new Map<bigint, IOUView>();
  #open = new Map<Address, bigint[]>();
  #defaulted = new Map<Address, bigint[]>();
  #iouCount = 0n;
  #roles = new Map<Hex, Set<Address>>();
  #balances = { LUSD: new Map<Address, bigint>(), LCOL: new Map<Address, bigint>() };
  #allowances = { LUSD: new Map<Address, bigint>(), LCOL: new Map<Address, bigint>() };
  #nonces = new Map<Address, Set<bigint>>();
  #rounds = new Map<bigint, ReturnType<typeof emptyRound>>();
  #proposed = new Map<bigint, Reduction[]>();
  #scheduledRound?: bigint;
  #defaultFund = 0n;
  #rewardPool = 0n;
  #rewards = new Map<Address, bigint>();
  #seized = new Map<Address, bigint>();
  #seizedAtDefault = new Map<Address, bigint>();
  #recovery = new Map<Address, bigint>();
  #lastSwap = new Map<Address, number>();
  #events: SimEvent[] = [];
  #sequence = 0n;

  constructor(options: SimOptions = {}) {
    this.clock = options.clock ?? new SimClock();
    this.pool = options.pool ?? new SimPool();
    this.genesis = this.clock.now();
    this.address = normalize(options.address ?? '0x0000000000000000000000000000000000000296');
    this.admin = normalize(options.admin ?? '0x0000000000000000000000000000000000000001');
    this.domain = { name: NETTED_EIP712_NAME, version: NETTED_EIP712_VERSION, chainId: 296, verifyingContract: this.address };
    this.roundLength = options.roundLength ?? 45;
    this.finalizeWindow = options.finalizeWindow ?? 15;
    this.gracePeriod = options.gracePeriod ?? 60;
    if (!this.roundLength || !this.finalizeWindow) fail('InvalidAmount');
    this.#params = { ...defaultParams, ...options.params };
    this.#checkParams(this.#params);
    this.#seed = options.seed ?? 0;
    this.#roles.set(DEFAULT_ADMIN_ROLE, new Set([this.admin]));
    if (options.initialState) {
      for (const [address, member] of options.initialState.members) this.#members.set(normalize(address), { ...member });
      for (const iou of options.initialState.ious) {
        const debtor = normalize(iou.debtor);
        this.#ious.set(iou.id, { ...iou, debtor, creditor: normalize(iou.creditor) });
        if (iou.state === 'Open') this.#append(this.#open, debtor, iou.id);
        if (iou.state === 'Defaulted' || iou.state === 'WrittenOff') this.#append(this.#defaulted, debtor, iou.id);
        if (iou.id > this.#iouCount) this.#iouCount = iou.id;
      }
    }
  }

  now() { return this.clock.now(); }
  spot() { return this.pool.spot(); }
  quoteOut(lcolIn: bigint) { return this.pool.quote('LCOL', lcolIn); }
  get params() { return { ...this.#params }; }
  get defaultFund() { return this.#defaultFund; }
  get rewardPool() { return this.#rewardPool; }
  get events() { return this.#events.map((event) => ({ ...event, args: { ...event.args } })); }
  getMembers() { return [...this.#members.keys()]; }
  getMember(address: Address) { return { ...this.#member(address) }; }
  getIOU(id: bigint) { return { ...(this.#ious.get(id) ?? emptyIOU()) }; }
  getIOUs() { return [...this.#ious.values()].map((iou) => ({ ...iou })); }
  getOpenDebtorIOUs(address: Address) { return [...(this.#open.get(normalize(address)) ?? [])]; }
  getDefaultedDebtorIOUs(address: Address) { return [...(this.#defaulted.get(normalize(address)) ?? [])]; }
  getRound(id: bigint) { return { ...(this.#rounds.get(id) ?? emptyRound()) }; }
  seized(address: Address) { return this.#seized.get(normalize(address)) ?? 0n; }
  seizedAtDefault(address: Address) { return this.#seizedAtDefault.get(normalize(address)) ?? 0n; }
  lastLiquidationSwap(address: Address) { return this.#lastSwap.get(normalize(address)) ?? 0; }
  recoveryPot(address: Address) { return this.#recovery.get(normalize(address)) ?? 0n; }
  solverRewards(address: Address) { return this.#rewards.get(normalize(address)) ?? 0n; }
  lusdBalance(address: Address) { return this.balance('LUSD', address); }
  balance(token: Token, address: Address) { return this.#balances[token].get(normalize(address)) ?? 0n; }
  collateralValue(address: Address) { return this.#value(this.#member(address).deposit); }
  hasRole(role: Hex, address: Address) { return this.#roles.get(role)?.has(normalize(address)) ?? false; }

  availableCredit(address: Address) {
    const { creditLimit, outstanding } = this.#member(address);
    return creditLimit > outstanding ? creditLimit - outstanding : 0n;
  }

  currentRoundId() { return BigInt(Math.floor((this.now() - this.genesis) / this.roundLength)); }
  roundWindow(id: bigint) {
    const start = this.genesis + Number(id) * this.roundLength;
    return { start, end: start + this.roundLength };
  }

  createAgentAccount(label: string): AgentAccount {
    const existing = this.#accounts.get(label);
    if (existing) return { ...existing };
    const privateKey = keccak256(toHex(JSON.stringify([this.#seed, label])));
    const agent = { privateKey, evm: normalize(privateKeyToAccount(privateKey).address), accountId: `0.0.${this.#accounts.size + 1000}` };
    this.#accounts.set(label, agent);
    return { ...agent };
  }

  mint(token: Token, account: Address, amount: bigint) {
    if (amount < 0n) fail('InvalidAmount');
    this.#storeBalance(token, account, this.balance(token, account) + amount);
  }

  approve(token: Token, owner: Address, amount: bigint) {
    if (amount < 0n) fail('InvalidAmount');
    this.#allowances[token].set(normalize(owner), amount);
  }

  grantRole(caller: Address, role: Hex, account: Address) {
    this.#requireRole(DEFAULT_ADMIN_ROLE, caller);
    const accounts = this.#roles.get(role) ?? new Set<Address>();
    account = normalize(account);
    if (!accounts.has(account)) {
      accounts.add(account);
      this.#roles.set(role, accounts);
      this.#emit('RoleGranted', { role, account, sender: normalize(caller) });
    }
    return this.#tx();
  }

  setParams(caller: Address, params: SimParams) {
    this.#requireRole(DEFAULT_ADMIN_ROLE, caller);
    this.#checkParams(params);
    this.#params = { ...params };
    this.#emit('ParamsUpdated');
    return this.#tx();
  }

  join(address: Address, lcol: bigint) {
    address = normalize(address);
    const member = this.#member(address);
    if ((member.status !== 'None' && member.status !== 'Exited') || lcol <= 0n) fail('InvalidAmount');
    const creditLimit = bps(this.#value(lcol), this.#params.baseLtvBps);
    this.#pull('LCOL', address, this.address, lcol);
    if (member.status === 'Exited') this.#defaulted.delete(address);
    this.#members.set(address, { ...member, status: 'Active', joinedAt: this.now(), deposit: lcol, creditLimit, outstanding: 0n });
    this.#emit('MemberJoined', { member: address, deposit: lcol, creditLimit });
    return this.#tx();
  }

  addDeposit(address: Address, amount: bigint) {
    address = normalize(address);
    const member = this.#member(address);
    if (!canTrade(member.status)) fail('DebtorNotActive');
    if (amount <= 0n) fail('InvalidAmount');
    this.#pull('LCOL', address, this.address, amount);
    member.deposit += amount;
    this.#emit('DepositChanged', { member: address, deposit: member.deposit });
    return this.#tx();
  }

  withdrawDeposit(address: Address, amount: bigint) {
    address = normalize(address);
    const member = this.#member(address);
    if (member.status !== 'Active') fail('DebtorNotActive');
    if (amount <= 0n || amount > member.deposit) fail('InvalidAmount');
    const deposit = member.deposit - amount;
    const maxLimit = bps(this.#value(deposit), this.#params.maxLtvBps);
    if (member.outstanding > maxLimit) fail('InsufficientCredit');
    this.#move('LCOL', this.address, address, amount);
    member.deposit = deposit;
    member.creditLimit = min(member.creditLimit, maxLimit);
    this.#emit('DepositChanged', { member: address, deposit });
    return this.#tx();
  }

  async issueIOU(auth: IOUAuth, signature: Hex) {
    const debtor = normalize(auth.debtor);
    const creditor = normalize(auth.creditor);
    if (BigInt(this.now()) > auth.expiry) fail('SignatureExpired');
    let signer: Address | undefined;
    try {
      // OpenZeppelin accepts canonical 65-byte signatures.
      if (signature.length === 132 && BigInt(`0x${signature.slice(66, 130)}`) <= 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n &&
          ['1b', '1c'].includes(signature.slice(-2).toLowerCase())) {
        signer = await recoverAddress({
          hash: hashTypedData({ domain: this.domain, types: IOU_AUTH_TYPES, primaryType: 'IOUAuth', message: auth }), signature,
        });
      }
    } catch { fail('BadSignature'); }
    if (!signer || normalize(signer) !== debtor) fail('BadSignature');
    return this.#issueVerified(auth, debtor, creditor);
  }

  #issueVerified(auth: IOUAuth, debtor: Address, creditor: Address) {
    if (BigInt(this.now()) > auth.expiry) fail('SignatureExpired');
    const nonces = this.#nonces.get(debtor) ?? new Set<bigint>();
    if (nonces.has(auth.nonce)) fail('NonceUsed');
    if (!canTrade(this.#member(debtor).status)) fail('DebtorNotActive');
    if (!canTrade(this.#member(creditor).status)) fail('CreditorNotActive');
    if (debtor === creditor) fail('SelfIOU');
    if (auth.amount < this.#params.minIOUAmount) fail('AmountTooSmall');
    if (auth.dueAt <= BigInt(this.now())) fail('InvalidDue');
    if (auth.amount > this.availableCredit(debtor)) fail('InsufficientCredit');
    if (auth.dueAt > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('IOU due time exceeds the simulation clock range');
    const dueAt = Number(auth.dueAt);
    const iouId = this.#recordIOU(debtor, creditor, auth.amount, dueAt, auth.refHash, false);
    nonces.add(auth.nonce);
    this.#nonces.set(debtor, nonces);
    this.#emit('IOUIssued', { id: iouId, debtor, creditor, amount: auth.amount, dueAt, refHash: auth.refHash });
    return { ...this.#tx(), iouId };
  }

  cancelIOU(creditor: Address, id: bigint) {
    creditor = normalize(creditor);
    const iou = this.#ious.get(id) ?? emptyIOU();
    if (creditor !== iou.creditor) fail('NotCreditor');
    if (!canTrade(this.#member(creditor).status)) fail('CreditorNotActive');
    if (iou.state !== 'Open') fail('IOUNotOpen');
    if (iou.senior) fail('SeniorNotClearable');
    this.#member(iou.debtor).outstanding -= iou.remaining;
    this.#close(iou, 'Cancelled');
    this.#emit('IOUCancelled', { id, remaining: iou.remaining });
    return this.#tx();
  }

  settle(debtor: Address, id: bigint, amount: bigint) {
    debtor = normalize(debtor);
    const iou = this.#ious.get(id) ?? emptyIOU();
    if (debtor !== iou.debtor) fail('NotDebtor');
    if (iou.state !== 'Open') fail('IOUNotOpen');
    if (amount <= 0n || amount > iou.remaining) fail('ExceedsRemaining');
    const bridge = iou.creditor === this.address;
    const recovery = this.#member(iou.creditor).status === 'InDefault';
    this.#pull('LUSD', debtor, bridge || recovery ? this.address : iou.creditor, amount);
    if (bridge) this.#defaultFund += amount;
    else if (recovery) this.#recovery.set(iou.creditor, this.recoveryPot(iou.creditor) + amount);
    const member = this.#member(debtor);
    member.settledVolume += amount;
    this.#reduce(iou, amount, 'Settled');
    this.#emit('IOUSettled', { id, amount, remaining: iou.remaining });
    return this.#tx();
  }

  proposeClearing(solver: Address, roundId: bigint, reductions: Reduction[]) {
    solver = normalize(solver);
    if (roundId !== this.currentRoundId()) fail('WrongRound');
    if (roundId !== 0n) {
      const previous = this.getRound(roundId - 1n);
      if (previous.bestHash !== zeroHash && !previous.finalized &&
          this.now() < this.roundWindow(roundId - 1n).end + this.finalizeWindow) fail('PreviousRoundPending');
    }
    const result = this.#validate(roundId, reductions);
    if (!result.ok) throw new SimRevert(result.error);
    const round = this.getRound(roundId);
    const isBest = result.score > round.bestScore;
    if (isBest) {
      this.#rounds.set(roundId, { ...round, bestScore: result.score, bestHash: reductionHash(reductions), bestSolver: solver });
      this.#proposed.set(roundId, reductions.map((entry) => ({ ...entry })));
    }
    this.#emit('ClearingProposed', { roundId, solver, score: result.score, isBest });
    return { ...this.#tx(), score: result.score };
  }

  finalizeRound(roundId: bigint, reductions: Reduction[]) {
    if (roundId >= this.currentRoundId()) fail('RoundNotOver');
    if (this.now() >= this.roundWindow(roundId).end + this.finalizeWindow) fail('RoundExpired');
    const round = this.getRound(roundId);
    if (round.finalized) fail('AlreadyFinalized');
    if (round.bestHash === zeroHash) fail('NoProposal');
    if (reductionHash(reductions) !== round.bestHash) fail('HashMismatch');
    const result = this.#validate(roundId, reductions);
    this.#rounds.set(roundId, { ...round, finalized: true });
    if (!result.ok) {
      this.#emit('ClearingVoided', { roundId });
      return this.#tx();
    }
    for (const { iouId, amount } of reductions) {
      const iou = this.#ious.get(iouId)!;
      this.#reduce(iou, amount, 'Cleared');
      this.#emit('IOUReduced', { id: iouId, amount, remaining: iou.remaining });
    }
    const reward = round.bestScore >= this.#params.minScoreForReward && this.#params.solverRewardPerRound <= this.#rewardPool
      ? this.#params.solverRewardPerRound : 0n;
    this.#rewardPool -= reward;
    this.#rewards.set(round.bestSolver, this.solverRewards(round.bestSolver) + reward);
    this.#emit('ClearingApplied', { roundId, solver: round.bestSolver, score: round.bestScore, count: reductions.length, reward });
    return this.#tx();
  }

  runClearingRound() {
    const id = this.currentRoundId();
    if (this.#scheduledRound === id) return;
    this.#scheduledRound = id;
    const previous = this.getRound(id - 1n);
    if (id > 0n && previous.bestHash !== zeroHash && !previous.finalized &&
        this.now() < this.roundWindow(id - 1n).end + this.finalizeWindow) {
      this.finalizeRound(id - 1n, this.#proposed.get(id - 1n)!);
    }
    const defaulted = this.#defaultedAddresses();
    const eligible = this.getIOUs().filter((iou) => iou.state === 'Open' && !iou.senior &&
      !defaulted.has(iou.debtor) && !defaulted.has(iou.creditor));
    const graph = buildGraph(eligible, this.now(), { roundEndSec: this.roundWindow(id).end, safetySec: this.#params.clearSafetySec });
    const ious = new Map(eligible.map((iou) => [iou.id, iou]));
    for (const [label, strategy] of [['solver-a', greedyLong], ['solver-b', greedyShort]] as const) {
      const result = strategy(graph, ious);
      if (result.score) this.proposeClearing(this.createAgentAccount(label).evm, id, result.reductions);
    }
  }

  seedDefaultFund(caller: Address, amount: bigint) {
    this.#requireRole(DEFAULT_ADMIN_ROLE, caller);
    if (amount <= 0n) fail('InvalidAmount');
    this.#pull('LUSD', caller, this.address, amount);
    this.#defaultFund += amount;
    return this.#tx();
  }

  fundRewardPool(caller: Address, amount: bigint) {
    if (amount <= 0n) fail('InvalidAmount');
    this.#pull('LUSD', caller, this.address, amount);
    this.#rewardPool += amount;
    this.#emit('RewardPoolFunded', { funder: normalize(caller), amount });
    return this.#tx();
  }

  claimSolverRewards(caller: Address) {
    const amount = this.solverRewards(caller);
    if (!amount) fail('NothingToClaim');
    this.#move('LUSD', this.address, caller, amount);
    this.#rewards.delete(normalize(caller));
    this.#emit('SolverRewardsClaimed', { solver: normalize(caller), amount });
    return this.#tx();
  }

  setCreditLimit(caller: Address, address: Address, newLimit: bigint, reasonHash = zeroHash as Hex) {
    this.#requireRole(OFFICER_ROLE, caller);
    address = normalize(address);
    const member = this.#member(address);
    if (!canTrade(member.status)) fail('DebtorNotActive');
    const oldLimit = member.creditLimit;
    if (newLimit > oldLimit) {
      if (newLimit > bps(this.collateralValue(address), this.#params.maxLtvBps)) fail('AboveMaxLtv');
      const relative = bps(oldLimit, this.#params.maxStepUpBps);
      const step = relative > this.#params.minStepUp ? relative : this.#params.minStepUp;
      if (newLimit - oldLimit > step) fail('StepTooLarge');
    }
    if (newLimit < 0n) fail('InvalidAmount');
    member.creditLimit = newLimit;
    this.#emit('CreditLimitSet', { member: address, oldLimit, newLimit, reasonHash });
    return this.#tx();
  }

  setStatus(caller: Address, address: Address, status: MemberStatus, reasonHash = zeroHash as Hex) {
    this.#requireRole(OFFICER_ROLE, caller);
    address = normalize(address);
    const member = this.#member(address);
    if (!canTrade(member.status) || !canTrade(status) || member.status === status) fail('DebtorNotActive');
    member.status = status;
    this.#emit('StatusChanged', { member: address, status: statusCode[status], reasonHash });
    return this.#tx();
  }

  bridgeLoan(caller: Address, address: Address, principal: bigint, durationSec: number, reasonHash = zeroHash as Hex) {
    this.#requireRole(OFFICER_ROLE, caller);
    address = normalize(address);
    const member = this.#member(address);
    if (!canTrade(member.status)) fail('DebtorNotActive');
    if (principal <= 0n || principal > this.#params.maxBridgeLoan) fail('BridgeCap');
    if (principal > this.#defaultFund) fail('FundTooLow');
    if (durationSec <= 0 || durationSec > this.#params.maxBridgeDuration) fail('InvalidDue');
    const open = this.#asDebtor(address, 'Open');
    const seniorTotal = open.reduce((total, iou) => iou.senior ? total + iou.remaining : total, principal);
    if (seniorTotal > this.#params.maxBridgePerMember) fail('BridgeCap');
    const amount = principal + bps(principal, this.#params.bridgeFeeBps);
    if (member.outstanding + amount > bps(this.collateralValue(address), this.#params.bridgeLtvBps)) fail('BridgeAboveLtv');
    if (open.length >= this.#params.maxOpenPerDebtor) fail('TooManyOpenIOUs');
    this.#move('LUSD', this.address, address, principal);
    const dueAt = this.now() + durationSec;
    const iouId = this.#recordIOU(address, this.address, amount, dueAt, reasonHash, true);
    this.#defaultFund -= principal;
    this.#emit('BridgeLoanIssued', { member: address, iouId, principal, dueAt, reasonHash });
    return { ...this.#tx(), iouId };
  }

  declareDefault(iouId: bigint) {
    const trigger = this.#ious.get(iouId) ?? emptyIOU();
    const debtor = trigger.debtor;
    const member = this.#member(debtor);
    if (member.status === 'InDefault') fail('AlreadyInDefault');
    if (trigger.state !== 'Open' || trigger.remaining === 0n) fail('IOUNotOpen');
    if (this.now() <= trigger.dueAt + this.gracePeriod) fail('InvalidDue');
    if (!canTrade(member.status)) fail('AlreadyInDefault');
    member.status = 'InDefault';
    const seized = this.seized(debtor) + member.deposit;
    this.#seized.set(debtor, seized);
    this.#seizedAtDefault.set(debtor, seized);
    this.#lastSwap.delete(debtor);
    member.deposit = member.creditLimit = member.outstanding = 0n;
    const ids = this.getOpenDebtorIOUs(debtor).sort((a, b) => a < b ? -1 : 1);
    for (const id of ids) {
      const iou = this.#ious.get(id)!;
      iou.defaultedAt = this.now();
      iou.state = 'Defaulted';
    }
    this.#open.delete(debtor);
    this.#defaulted.set(debtor, ids);
    this.#emit('DefaultDeclared', { member: debtor, iouId, seized });
    this.#emit('StatusChanged', { member: debtor, status: statusCode.InDefault, reasonHash: zeroHash });
    return this.#tx();
  }

  liquidationSwap(caller: Address, address: Address, lcolIn: bigint, minLusdOut: bigint, deadline: number, reasonHash = zeroHash as Hex) {
    this.#requireRole(LIQUIDATOR_ROLE, caller);
    address = normalize(address);
    if (this.#member(address).status !== 'InDefault') fail('NotInDefault');
    if (lcolIn <= 0n || lcolIn > this.seized(address)) fail('InvalidAmount');
    if (lcolIn > bps(this.#seizedAtDefault.get(address) ?? 0n, this.#params.maxChunkBps)) fail('ChunkTooLarge');
    const last = this.#lastSwap.get(address);
    if (last && this.now() < last + this.#params.liquidationCooldown) fail('Cooldown');
    if (deadline < this.now()) fail('InvalidDue');
    const quote = this.quoteOut(lcolIn);
    if (minLusdOut < bps(quote, 10_000n - this.#params.maxSlippageBps)) fail('SlippageTooHigh');

    const lusdOut = this.#swap(this.address, 'LCOL', lcolIn, minLusdOut);
    this.#seized.set(address, this.seized(address) - lcolIn);
    this.#lastSwap.set(address, this.now());
    this.#recovery.set(address, this.recoveryPot(address) + lusdOut);
    this.#emit('SwapExecuted', { member: address, kind: 1, lcolIn, lusdOut, reasonHash });
    return { ...this.#tx(), amountOut: lusdOut };
  }

  totalClaims(address: Address) {
    return this.#asDebtor(address, 'Defaulted').reduce((total, iou) => total + iou.remaining, 0n);
  }

  distributeRecovery(caller: Address, address: Address) {
    this.#requireRole(LIQUIDATOR_ROLE, caller);
    address = normalize(address);
    const member = this.#member(address);
    if (member.status !== 'InDefault') fail('NotInDefault');
    const claims = this.totalClaims(address);
    const pot = this.recoveryPot(address);
    const unsold = this.seized(address);
    if (unsold > 0n && pot < claims) fail('StillSeized');
    this.#ensureBalance('LCOL', this.address, unsold);
    this.#ensureBalance('LUSD', this.address, pot);
    this.#recovery.delete(address);
    if (unsold > 0n) {
      this.#seized.delete(address);
      this.#move('LCOL', this.address, address, unsold);
    }
    let remaining = pot;
    let toFund = 0n;
    let toCreditors = 0n;
    const defaulted = this.#asDebtor(address, 'Defaulted');
    for (const iou of defaulted.filter(({ senior }) => senior)) {
      const paid = min(remaining, iou.remaining);
      iou.remaining -= paid;
      remaining -= paid;
      toFund += paid;
    }
    const junior = defaulted.filter(({ senior }) => !senior);
    const juniorClaims = junior.reduce((sum, iou) => sum + iou.remaining, 0n);
    const budget = min(juniorClaims, remaining);
    remaining -= budget;
    let distributed = 0n;
    for (const iou of junior) {
      if (!budget) break;
      const share = budget * iou.remaining / juniorClaims;
      if (!share) continue;
      distributed += share;
      iou.remaining -= share;
      if (iou.remaining === 0n) iou.released = true;
      const creditorStatus = this.#member(iou.creditor).status;
      if (creditorStatus === 'InDefault') {
        this.#recovery.set(iou.creditor, this.recoveryPot(iou.creditor) + share);
        toCreditors += share;
      } else if (creditorStatus === 'Exited') {
        toFund += share;
      } else {
        this.#move('LUSD', this.address, iou.creditor, share);
        toCreditors += share;
      }
    }
    const dust = budget - distributed;
    toFund += dust;
    this.#defaultFund += toFund;
    if (remaining) this.#move('LUSD', this.address, address, remaining);
    if (this.#openAsCreditor(address) === 0 && this.recoveryPot(address) === 0n) {
      member.status = 'Exited';
      this.#emit('MemberExited', { member: address });
      this.#emit('StatusChanged', { member: address, status: statusCode.Exited, reasonHash: zeroHash });
    }
    this.#emit('RecoveryDistributed', { member: address, toDefaultFund: toFund, toCreditors, toMember: remaining, shortfall: claims - min(claims, pot) + dust });
    return this.#tx();
  }

  writeOff(id: bigint) {
    const iou = this.#ious.get(id) ?? emptyIOU();
    if (iou.state !== 'Defaulted' || !iou.remaining || this.#member(iou.debtor).status !== 'Exited') fail('NotWritableOff');
    iou.state = 'WrittenOff';
    if (iou.creditor !== this.address) iou.released = true;
    this.#emit('IOUWrittenOff', { id, remaining: iou.remaining });
    return this.#tx();
  }

  transferLusd(from: Address, to: Address, amount: bigint) {
    this.#move('LUSD', from, to, amount);
    return this.#tx();
  }

  swap(from: Address, tokenIn: Token, amount: bigint, minOut: bigint) {
    const amountOut = this.#swap(from, tokenIn, amount, minOut);
    return { ...this.#tx(), amountOut };
  }

  #swap(from: Address, tokenIn: Token, amount: bigint, minOut: bigint) {
    this.#ensureBalance(tokenIn, from, amount);
    const output = this.pool.swap(tokenIn, amount, minOut);
    this.#storeBalance(tokenIn, from, this.balance(tokenIn, from) - amount);
    this.mint(tokenIn === 'LUSD' ? 'LCOL' : 'LUSD', from, output);
    return output;
  }

  #member(address: Address) { return this.#members.get(normalize(address)) ?? emptyMember(); }
  #value(lcol: bigint) { return lcol * this.spot() / 100_000_000n; }
  #asDebtor(address: Address, state: 'Open' | 'Defaulted') {
    const ids = state === 'Open' ? this.getOpenDebtorIOUs(address) : this.getDefaultedDebtorIOUs(address);
    return ids.map((id) => this.#ious.get(id)!);
  }
  #append(list: Map<Address, bigint[]>, address: Address, id: bigint) {
    const ids = list.get(address) ?? [];
    ids.push(id);
    list.set(address, ids);
  }
  #openAsCreditor(address: Address) {
    return [...this.#ious.values()].filter((iou) => iou.creditor === address && iou.creditor !== this.address && !iou.released &&
      (iou.state === 'Open' || iou.state === 'Defaulted')).length;
  }

  #recordIOU(debtor: Address, creditor: Address, amount: bigint, dueAt: number, refHash: Hex, senior: boolean) {
    if (this.#asDebtor(debtor, 'Open').length >= this.#params.maxOpenPerDebtor) fail('TooManyOpenIOUs');
    const id = ++this.#iouCount;
    this.#ious.set(id, { ...emptyIOU(), id, debtor, creditor, original: amount, remaining: amount, createdAt: this.now(), dueAt, refHash, senior, state: 'Open' });
    this.#append(this.#open, debtor, id);
    this.#member(debtor).outstanding += amount;
    return id;
  }

  #close(iou: IOUView, state: 'Settled' | 'Cleared' | 'Cancelled') {
    const open = this.#open.get(iou.debtor)!;
    const index = open.indexOf(iou.id);
    open[index] = open.at(-1)!;
    open.pop();
    iou.state = state;
    if (iou.creditor !== this.address) iou.released = true;
  }
  #reduce(iou: IOUView, amount: bigint, state: 'Settled' | 'Cleared') {
    iou.remaining -= amount;
    this.#member(iou.debtor).outstanding -= amount;
    if (!iou.remaining) this.#close(iou, state);
  }
  #defaultedAddresses() {
    return new Set([...this.#members.entries()].filter(([, member]) => member.status === 'InDefault').map(([address]) => address));
  }
  #validate(id: bigint, reductions: Reduction[]) {
    return validateClearing(reductions, this.#ious, this.roundWindow(id).end, this.#params.clearSafetySec, this.#defaultedAddresses());
  }

  #storeBalance(token: Token, address: Address, amount: bigint) { this.#balances[token].set(normalize(address), amount); }
  #ensureBalance(token: Token, address: Address, amount: bigint) {
    if (amount < 0n) fail('InvalidAmount');
    if (this.balance(token, address) < amount) fail('ERC20InsufficientBalance');
  }
  #move(token: Token, from: Address, to: Address, amount: bigint) {
    this.#ensureBalance(token, from, amount);
    this.#storeBalance(token, from, this.balance(token, from) - amount);
    this.#storeBalance(token, to, this.balance(token, to) + amount);
  }
  #pull(token: Token, from: Address, to: Address, amount: bigint) {
    const normalized = normalize(from);
    const allowed = this.#allowances[token].get(normalized) ?? 0n;
    if (allowed < amount) fail('ERC20InsufficientAllowance');
    this.#move(token, from, to, amount);
    if (allowed !== (1n << 256n) - 1n) this.#allowances[token].set(normalized, allowed - amount);
  }
  #checkParams(params: SimParams) {
    if (params.baseLtvBps > params.maxLtvBps || params.maxLtvBps > 10_000n ||
        params.bridgeLtvBps > 10_000n || params.maxChunkBps > 10_000n || params.maxSlippageBps > 10_000n) fail('InvalidAmount');
  }
  #requireRole(role: Hex, caller: Address) {
    if (!this.hasRole(role, caller)) fail('AccessControlUnauthorizedAccount');
  }
  #emit(name: string, args: SimEvent['args'] = {}) {
    this.#events.push({ name, timestamp: this.now(), args });
  }
  #tx(): TxRef { return { hash: numberToHex(++this.#sequence, { size: 32 }) }; }
}
