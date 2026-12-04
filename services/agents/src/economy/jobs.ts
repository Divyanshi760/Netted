import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { type FleetDirectory, type FleetEntry } from '@netted/shared';
import { buyOnCredit, createCreditSeller, getCreditQuote } from '@netted/x402-iou';
import { isAddressEqual, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { AgentAccount, Backend, IOUView } from '../backends/types.js';
import type { EconomyMode } from '../backends/sim/createSimulation.js';
import { marketPrices, offer, units } from './catalog.js';

type Policy = 'ai' | 'fixed';
type Candidate = { seller: Address; price: string };
type QuoteTable = { recommended: Address | null; candidates: Candidate[] };
type Plan = {
  seller: FleetEntry; service: string; price: bigint; inputs: Plan[];
  payment?: 'credit' | 'cash'; decision?: { candidates: Candidate[]; reason: string };
};
type Budget = Map<Address, { credit: bigint; cash: bigint; collateral: bigint }>;
type Job = { id: number; role: string; seller: string; service: string };
type Payment = { seller: FleetEntry; price: bigint; url: string };
type ActiveMarket = { plan: Plan; amount: bigint; payableAt: number };
type MarketOrder = { service: string; job?: string };

export interface EconomyOptions {
  backend: Backend;
  directory: FleetDirectory;
  account: (label: string) => AgentAccount | undefined;
  market: Address;
  origin: string;
  contract: Address;
  asset: Address;
  mode: EconomyMode;
  policy: Policy;
  simulated?: boolean;
  reserve: bigint;
  random: () => number;
  request?: typeof fetch;
  resolveBuyer: (name: string) => Promise<{ address: Address | null; status: string | null }>;
  evaluate: (body: { buyer: Address; dueSeconds: number; candidates: Candidate[] }) => Promise<QuoteTable>;
  collateralForCash?: (target: bigint, maximum: bigint) => bigint | undefined;
  production?: (seconds: number, signal: AbortSignal) => Promise<unknown>;
}
const key = (address: Address) => address.toLowerCase() as Address;
const abort = (signal: AbortSignal) => signal.throwIfAborted();

export function createEconomy(opts: EconomyOptions) {
  const { backend, directory } = opts;
  const events = new EventEmitter();
  events.setMaxListeners(0);
  const active = new Map<number, Job>();
  const waiting: ActiveMarket[] = [];
  const marketPays = new Map<string, boolean>();
  const handlers = new Map<string, ReturnType<typeof createCreditSeller>>();
  const prepared = new Map<string, { plan: Plan; buyer: Address; signal: AbortSignal }>();
  let controller = new AbortController();
  let nextJob = 0;
  let nextRequest = 0;
  let nextNonce = 0n;
  let busy = false;
  let suspended = false;
  let revenueDelay = 30;
  let settlementPaused = false;
  let deepBriefEnabled = false;
  let ticking: Promise<void> | undefined;
  const now = () => backend.now();
  const request = opts.request ?? fetch;
  const creditNonce = () => `0x${(++nextNonce).toString(16).padStart(64, '0')}` as const;

  function emit(type: string, data: object) {
    events.emit('event', { type, source: 'agents', ts: Date.now(), data });
  }

  function urlFor(seller: FleetEntry, service: string) {
    const base = seller.x402Base || `${opts.origin}/agents/${encodeURIComponent(seller.label)}/services`;
    return `${base.replace(/\/$/, '')}/${encodeURIComponent(service)}`;
  }

  async function budgetFor(budgets: Budget, address: Address, ious: readonly IOUView[]) {
    const id = key(address);
    const prior = budgets.get(id);
    if (prior) return prior;
    const [member, cash] = await Promise.all([backend.getMember(address), backend.lusdBalance(address)]);
    const dues = ious.filter((iou) => iou.state === 'Open' && key(iou.debtor) === id && iou.dueAt <= now() + 300)
      .reduce((sum, iou) => sum + iou.remaining, 0n);
    const result = { credit: member.creditLimit - member.outstanding, cash: cash - dues - opts.reserve, collateral: 0n };
    if (opts.mode === 'cash-sell' && 'balance' in backend && typeof backend.balance === 'function') result.collateral = backend.balance('LCOL', address) as bigint;
    budgets.set(id, result);
    return result;
  }

  async function findOffers(buyer: FleetEntry, service: string, signal: AbortSignal) {
    const entries = (await directory.sellersOf(service)).filter((seller) => !isAddressEqual(seller.evm, buyer.evm) && offer(seller.role, service));
    if (!entries.length) throw new Error('no_seller');
    const found = await Promise.allSettled(entries.map(async (seller): Promise<Payment> => {
      abort(signal);
      const url = urlFor(seller, service);
      const maxPrice = units(offer(seller.role, service)![0]);
      const quote = opts.mode === 'netted' ? await getCreditQuote(url, { seller, contract: opts.contract, asset: opts.asset, maxPrice, request, signal }) : undefined;
      return { seller, url, price: quote ? BigInt(quote.accepts[0].amount) : maxPrice };
    }));
    const candidates = found.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    if (!candidates.length) throw new Error('no_valid_quote');
    candidates.sort((a, b) => a.price < b.price ? -1 : a.price > b.price ? 1 : 0);
    return candidates;
  }

  async function planJob(
    seller: FleetEntry, service: string, price: bigint, budgets: Budget, signal: AbortSignal,
    ious: readonly IOUView[], ancestors: string[] = [],
  ): Promise<Plan> {
    abort(signal);
    const item = offer(seller.role, service);
    if (!item) throw new Error('unknown_service');
    const step = `${seller.label}/${service}`;
    if (ancestors.includes(step)) throw new Error('recursive_recipe');
    const ancestry = [...ancestors, step];
    const inputs: Plan[] = [];
    for (const input of item[1]) {
      const candidates = await findOffers(seller, input, signal);
      const candidateTable = candidates.map((c) => ({ seller: c.seller.evm, price: c.price.toString() }));
      const table = opts.mode === 'netted' && opts.policy === 'ai'
        ? await opts.evaluate({ buyer: seller.evm, dueSeconds: 300, candidates: candidateTable }) : undefined;
      const ordered = table ? [...candidates].sort((a, b) => {
        const rank = (entry: Payment) => {
          if (table.recommended && isAddressEqual(entry.seller.evm, table.recommended)) return -1;
          const index = table.candidates.findIndex((candidate) => isAddressEqual(candidate.seller, entry.seller.evm));
          return index >= 0 ? index : candidates.length;
        };
        return rank(a) - rank(b);
      }) : candidates;
      let child: Plan | undefined;
      for (const candidate of ordered) {
        const trial = new Map([...budgets].map(([address, funds]) => [address, { ...funds }]));
        const buyer = await budgetFor(trial, seller.evm, ious);
        let payment: Plan['payment'];
        if (opts.mode === 'netted' && buyer.credit >= candidate.price) {
          buyer.credit -= candidate.price;
          payment = 'credit';
        } else if (opts.mode !== 'netted' || opts.simulated) {
          if (buyer.cash < candidate.price && opts.mode === 'cash-sell') {
            const shortage = candidate.price - buyer.cash;
            const sale = opts.collateralForCash?.(shortage, buyer.collateral);
            if (sale === undefined) continue;
            buyer.collateral -= sale;
            buyer.cash += shortage;
          }
          if (buyer.cash < candidate.price) continue;
          buyer.cash -= candidate.price;
          (await budgetFor(trial, candidate.seller.evm, ious)).cash += candidate.price;
          payment = 'cash';
        }
        if (!payment) continue;
        try {
          child = { ...await planJob(candidate.seller, input, candidate.price, trial, signal, ious, ancestry), payment };
        } catch {
          abort(signal);
          continue;
        }
        for (const [address, entry] of trial) budgets.set(address, entry);
        break;
      }
      if (!child) throw new Error(`cannot_buy_${input}`);
      child.decision = { candidates: table?.candidates ?? candidateTable, reason: table ? 'liquidity_adjusted_cost' : 'cheapest' };
      inputs.push(child);
    }
    return { seller, price, service, inputs };
  }

  async function execute(plan: Plan, signal: AbortSignal) {
    const job = { id: ++nextJob, role: plan.seller.role, seller: plan.seller.label, service: plan.service };
    active.set(job.id, job);
    emit('job.created', job);
    try {
      for (const child of plan.inputs) {
        abort(signal);
        emit('purchase.decided', {
          buyer: plan.seller.label, service: child.service, seller: child.seller.label, payment: child.payment, ...child.decision,
        });
        if (child.payment === 'cash') {
          const buyer = plan.seller.evm;
          if (opts.mode === 'cash-sell') {
            const cash = await backend.lusdBalance(buyer);
            const shortage = child.price - (cash - opts.reserve);
            if (shortage > 0n) {
              const wallet = 'balance' in backend && typeof backend.balance === 'function' ? backend.balance('LCOL', buyer) as bigint : 0n;
              const sale = opts.collateralForCash?.(shortage, wallet);
              if (sale === undefined) throw new Error('cash_shortfall');
              await backend.swap(buyer, 'LCOL', sale, shortage);
            }
          }
          await backend.transferLusd(buyer, child.seller.evm, child.price);
          await execute(child, signal);
          continue;
        }
        const account = opts.account(plan.seller.label);
        if (!account || !isAddressEqual(account.evm, plan.seller.evm)) throw new Error('seller_key_mismatch');
        const url = urlFor(child.seller, child.service);
        const quote = await getCreditQuote(url, { seller: child.seller, asset: opts.asset, contract: opts.contract, maxPrice: child.price, request, signal });
        if (BigInt(quote.accepts[0].amount) !== child.price) throw new Error('quote_changed');
        const requestId = quote.accepts[0].extra.requestId;
        prepared.set(requestId, { plan: child, buyer: account.evm, signal });
        try {
          const { response, receipt } = await buyOnCredit(url, {
            buyer: privateKeyToAccount(account.privateKey), buyerEns: plan.seller.name, seller: child.seller,
            asset: opts.asset, contract: opts.contract, maxPrice: child.price, quote, request, now, signal,
            ...(opts.simulated && { nonce: creditNonce }),
          });
          await response.json();
          emit('payment.received', { seller: child.seller.label, buyer: plan.seller.label, iouId: receipt.iouId, transaction: receipt.transaction, service: child.service });
        } finally {
          prepared.delete(requestId);
        }
      }
      await (opts.production ?? ((seconds, cancelling) => sleep(seconds * 1000, undefined, { signal: cancelling })))(2 + Math.floor(opts.random() * 5), signal);
      abort(signal);
      emit('job.completed', job);
      return { service: plan.service, result: `${plan.seller.name} delivered ${plan.service}` };
    } catch (error) {
      emit('job.failed', { ...job, reason: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      active.delete(job.id);
    }
  }

  function claim() {
    if (busy || suspended) throw new Error('economy_busy');
    busy = true;
    return () => { busy = false; };
  }

  async function marketOrder({ service, job }: MarketOrder) {
    const price = marketPrices.get(service);
    if (!price) throw new Error('unknown_market_service');
    const release = claim();
    const signal = controller.signal;
    let seller: FleetEntry | undefined;
    let started = false;
    try {
      seller = (await directory.sellersOf(service)).find((candidate) => !!offer(candidate.role, service));
      if (!seller) throw new Error('no_seller');
      const plan = await planJob(seller, service, price, new Map(), signal, await backend.getIOUs());
      started = true;
      const delivery = await execute(plan, signal);
      waiting.push({ plan, amount: price, payableAt: now() + revenueDelay });
      return delivery;
    } catch (error) {
      if (!started) emit('job.failed', { id: ++nextJob, seller: seller?.label, role: seller?.role, service, job, reason: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      release();
    }
  }

  async function creditOrder(buyerLabel: string, sellerLabel: string, service: string) {
    const buyer = await directory.resolve(buyerLabel);
    const seller = await directory.resolve(sellerLabel);
    const wallet = opts.account(buyerLabel);
    const item = seller && offer(seller.role, service);
    if (!buyer || !seller || !wallet || !item || !isAddressEqual(wallet.evm, buyer.evm)) throw new Error('unknown_credit_order');
    return buyOnCredit(urlFor(seller, service), {
      buyer: privateKeyToAccount(wallet.privateKey), buyerEns: buyer.name, seller, asset: opts.asset,
      contract: opts.contract, maxPrice: units(item[0]), request, now, signal: controller.signal,
      ...(opts.simulated && { nonce: creditNonce }),
    });
  }

  async function handleSeller(label: string, service: string, incoming: Request) {
    const seller = (await directory.members()).find((member) => member.label === label);
    const account = opts.account(label);
    const item = seller && offer(seller.role, service);
    if (service === 'report' || (service === 'deep-brief' && !deepBriefEnabled) ||
        !seller || !account || !item || !isAddressEqual(account.evm, seller.evm)) return new Response(null, { status: 404 });
    const canonical = urlFor(seller, service);
    const normalized = new Request(canonical, { method: incoming.method, headers: incoming.headers, signal: incoming.signal });
    let handler = handlers.get(canonical);
    if (!handler) {
      handler = createCreditSeller({
        url: canonical, seller: seller.evm, name: seller.name, asset: opts.asset, contract: opts.contract,
        price: units(item[0]), product: { service, result: '' }, now, resolveBuyer: opts.resolveBuyer,
        ...(opts.simulated && { requestId: () => `00000000-0000-4000-8000-${(++nextRequest).toString(16).padStart(12, '0')}` }),
        availableCredit: async (address) => {
          const member = await backend.getMember(address);
          return member.creditLimit > member.outstanding ? member.creditLimit - member.outstanding : 0n;
        },
        issue: async (auth, signature) => {
          const tx = await backend.issueIOU(auth, signature);
          return { hash: tx.hash, id: tx.iouId };
        },
        cancel: (id) => Promise.resolve(backend.cancelIOU(seller.evm, id)),
        async prepare({ buyer, requestId, signal }) {
          const entry = prepared.get(requestId);
          if (entry) {
            if (!isAddressEqual(entry.buyer, buyer)) throw new Error('wrong_order_buyer');
            return { release: () => {}, deliver: () => execute(entry.plan, entry.signal) };
          }
          const release = claim();
          const jobSignal = AbortSignal.any([controller.signal, signal]);
          try {
            const plan = await planJob(seller, service, units(item[0]), new Map(), jobSignal, item[1].length ? await backend.getIOUs() : []);
            return { release, deliver: () => execute(plan, jobSignal) };
          } catch (error) {
            release();
            throw error;
          }
        },
      });
      handlers.set(canonical, handler);
    }
    return handler(normalized);
  }

  async function tick() {
    if (ticking) return ticking;
    if (suspended) return;
    ticking = (async () => {
      for (const payment of [...waiting]) {
        if (payment.payableAt > now() || marketPays.get(payment.plan.seller.role) === false) continue;
        await backend.transferLusd(opts.market, payment.plan.seller.evm, payment.amount);
        waiting.splice(waiting.indexOf(payment), 1);
        emit('market.paid', { seller: payment.plan.seller.label, service: payment.plan.service, amount: payment.amount.toString() });
      }
      if (settlementPaused || opts.mode !== 'netted') return;
      await backend.runClearingRound?.();
      const local = new Set((await directory.members()).filter(({ label }) => opts.account(label)).map(({ evm }) => key(evm)));
      const ious = (await backend.getIOUs()).filter((iou) => local.has(key(iou.debtor)) && iou.state === 'Open' && iou.dueAt <= now() + 60 && now() <= iou.dueAt + 60);
      for (const iou of ious.sort((a, b) => a.dueAt - b.dueAt)) {
        const balance = await backend.lusdBalance(iou.debtor);
        const available = iou.dueAt <= now() ? balance : balance - opts.reserve;
        if (iou.remaining <= available) await backend.settle(iou.debtor, iou.id, iou.remaining);
      }
    })().finally(() => { ticking = undefined; });
    return ticking;
  }

  async function stop() {
    suspended = true;
    controller.abort();
    while (busy || ticking) await sleep(25);
  }
  const state = () => ({ pendingJobs: [...active.values()], pendingMarketPayments: waiting.length });
  return {
    events, emit, marketOrder, creditOrder, handleSeller, tick, stop, state,
    get busy() { return busy; },
    get pendingPayments() { return waiting.length; },
    paymentSchedule: () => waiting.map(({ plan, amount, payableAt }) => ({
      role: plan.seller.role, amount: amount.toString(), payableAt, held: marketPays.get(plan.seller.role) === false,
    })),
    setRevenue: (role: string, on: boolean) => marketPays.set(role, on),
    setDelay: (seconds: number) => { revenueDelay = seconds; },
    pauseSettlement: (paused: boolean) => { settlementPaused = paused; },
    enableDeepBrief: (enabled: boolean) => { deepBriefEnabled = enabled; },
  };
}
