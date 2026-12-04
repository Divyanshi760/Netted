import type { Address } from './types.js';

export interface StressIOU {
  id: bigint;
  debtor: Address;
  creditor: Address;
  remaining: bigint;
  dueAt: number;
  senior: boolean;
}

export interface StressInput {
  nowSec: number;
  bucketSec?: number;
  horizonSec?: number;
  gracePeriod: number;
  members: ReadonlyMap<Address, { liquid: bigint; collateralValue: bigint }>;
  ious: readonly StressIOU[];
  external: ReadonlyMap<Address, readonly { atSec: number; amount: bigint }[]>;
  bridges?: readonly { member: Address; amount: bigint; dueAt: number }[];
  bridgeFeeBps?: bigint;
  defaultFundAddress?: Address;
  forceDefault?: Address;
  recoveryDelaySec?: number;
  liquidationHaircut?: number;
  noDefault?: ReadonlySet<Address>;
  rescued?: Address;
}

export interface StressResult {
  defaults: { member: Address; atSec: number }[];
  firstShortfall: Map<Address, { atSec: number; missing: bigint }>;
  lossByCreditor: Map<Address, bigint>;
  minBalance: Map<Address, { amount: bigint; atSec: number }>;
}

const DEFAULT_FUND = '0x0000000000000000000000000000000000000000';
const BPS = 10_000n;
const positive = (amount: bigint) => amount > 0n ? amount : 0n;

function simulate(input: StressInput) {
  const { nowSec, gracePeriod } = input;
  const end = nowSec + (input.horizonSec ?? 600);
  const bucketSec = input.bucketSec ?? 30;
  const delay = input.recoveryDelaySec ?? 90;
  if (!Number.isFinite(bucketSec) || bucketSec <= 0) {
    throw new RangeError('bucketSec must be positive and finite');
  }
  const retainedBps = BPS - BigInt(Math.round((input.liquidationHaircut ?? 0.05) * Number(BPS)));
  const balances = new Map([...input.members].map(([member, view]) => [member, positive(view.liquid)]));
  const defaults = new Map<Address, number>();
  const firstShortfall: StressResult['firstShortfall'] = new Map();
  const minBalance: StressResult['minBalance'] = new Map();
  const balance = (member: Address) => balances.get(member) ?? 0n;
  for (const member of input.noDefault ?? []) {
    minBalance.set(member, { amount: balance(member), atSec: nowSec });
  }

  const ious = input.ious.map(iou => ({ ...iou }));
  const inflows = [...input.external].flatMap(([member, items]) =>
    items.map(item => ({ member, ...item })),
  ).filter(item => item.atSec >= nowSec);
  let bridgeId = ious.reduce((max, iou) => iou.id > max ? iou.id : max, 0n);
  const bridgeIds = (input.bridges ?? []).map(bridge => {
    inflows.push({ member: bridge.member, amount: bridge.amount, atSec: nowSec });
    const id = ++bridgeId;
    ious.push({
      id,
      debtor: bridge.member,
      creditor: input.defaultFundAddress ?? DEFAULT_FUND,
      remaining: bridge.amount + bridge.amount * (input.bridgeFeeBps ?? 100n) / BPS,
      dueAt: bridge.dueAt,
      senior: true,
    });
    return id;
  });
  ious.sort((a, b) => a.dueAt - b.dueAt || Number(b.senior) - Number(a.senior)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  inflows.sort((a, b) => a.atSec - b.atSec);
  let nextInflow = 0;

  const deadline = (iou: StressIOU) => Math.max(nowSec, iou.dueAt + gracePeriod);
  // Check event times inside buckets so a receipt later in a bucket cannot cure
  // a deadline that has already passed.
  const checkpoints = new Set([nowSec, end, nowSec + delay]);
  for (let at = nowSec + bucketSec; at < end; at += bucketSec) checkpoints.add(at);
  for (const iou of ious) {
    checkpoints.add(Math.max(nowSec, iou.dueAt - 30));
    checkpoints.add(deadline(iou));
    checkpoints.add(deadline(iou) + delay);
  }
  for (const item of inflows) checkpoints.add(item.atSec);

  function defaultMember(member: Address, at: number) {
    defaults.set(member, at);
    const collateral = input.members.get(member)?.collateralValue ?? 0n;
    balances.set(member, balance(member) + collateral * retainedBps / BPS);
  }

  const paidNormally = new Set<bigint>();
  function pay(iou: StressIOU, amount: bigint) {
    iou.remaining -= amount;
    balances.set(iou.creditor, balance(iou.creditor) + amount);
  }

  function distribute(member: Address) {
    let pot = balance(member);
    if (pot <= 0n) return false;
    const claims = ious.filter(iou => iou.debtor === member && iou.remaining > 0n);
    for (const claim of claims.filter(iou => iou.senior)) {
      const amount = pot < claim.remaining ? pot : claim.remaining;
      pot -= amount;
      pay(claim, amount);
    }
    const juniors = claims.filter(iou => !iou.senior);
    const total = juniors.reduce((sum, claim) => sum + claim.remaining, 0n);
    const available = pot < total ? pot : total;
    if (available > 0n) {
      for (const claim of juniors) {
        const share = available * claim.remaining / total;
        pot -= share;
        pay(claim, share);
      }
    }
    if (pot === balance(member)) return false;
    balances.set(member, pot);
    return true;
  }

  for (const at of [...checkpoints].sort((a, b) => a - b)) {
    if (at < nowSec || at > end) continue;
    while (nextInflow < inflows.length && inflows[nextInflow].atSec <= at) {
      const { member, amount } = inflows[nextInflow++];
      balances.set(member, balance(member) + amount);
    }
    if (input.forceDefault && at === nowSec && !defaults.has(input.forceDefault)) {
      defaultMember(input.forceDefault, at);
    }

    function settle() {
      // An incoming payment can fund an earlier IOU in a later pass.
      for (let pass = 0; pass <= ious.length; pass++) {
        let changed = false;
        for (const [member, atDefault] of defaults) {
          if (atDefault + delay <= at && distribute(member)) changed = true;
        }
        for (const iou of ious) {
          const { debtor, remaining, dueAt } = iou;
          if (remaining <= 0n || dueAt - 30 > at || defaults.has(debtor)) continue;
          const rescued = debtor === input.rescued;
          if (!rescued && balance(debtor) < remaining) continue;
          if (!rescued) balances.set(debtor, balance(debtor) - remaining);
          pay(iou, remaining);
          paidNormally.add(iou.id);
          changed = true;
        }
        if (!changed) break;
      }
    }
    settle();

    const due = ious.filter(iou => iou.remaining > 0n && deadline(iou) === at
      && !defaults.has(iou.debtor));
    const totals = new Map<Address, bigint>();
    for (const iou of due) totals.set(iou.debtor, (totals.get(iou.debtor) ?? 0n) + iou.remaining);
    for (const [member, total] of totals) {
      const missing = positive(total - balance(member));
      if (missing > 0n && !firstShortfall.has(member)) firstShortfall.set(member, { atSec: at, missing });
      if (!input.noDefault?.has(member)) defaultMember(member, at);
    }
    for (const iou of due) {
      if (!input.noDefault?.has(iou.debtor)) continue;
      balances.set(iou.debtor, balance(iou.debtor) - iou.remaining);
      pay(iou, iou.remaining);
    }
    for (const [member, previous] of minBalance) {
      if (balance(member) < previous.amount) minBalance.set(member, { amount: balance(member), atSec: at });
    }
    settle();
  }

  const lossByCreditor: StressResult['lossByCreditor'] = new Map();
  for (const { debtor, creditor, remaining } of ious) {
    if (!defaults.has(debtor) || remaining === 0n) continue;
    lossByCreditor.set(creditor, (lossByCreditor.get(creditor) ?? 0n) + remaining);
  }
  const result: StressResult = {
    defaults: [...defaults].map(([member, atSec]) => ({ member, atSec })),
    firstShortfall,
    lossByCreditor,
    minBalance,
  };
  return { result, bridgeIds, paidNormally };
}

export function runStress(input: StressInput): StressResult {
  return simulate(input).result;
}

export function peakDeficit(input: StressInput, member: Address, untilSec: number): bigint {
  if (untilSec < input.nowSec) return 0n;
  const result = runStress({ ...input, horizonSec: untilSec - input.nowSec, noDefault: new Set([member]) });
  return positive(-(result.minBalance.get(member)?.amount ?? 0n));
}

export function pDefault(input: StressInput, member: Address): 0 | 1 {
  return runStress(input).defaults.some(item => item.member === member) ? 1 : 0;
}

export function cascade(input: StressInput, member: Address): { members: Address[]; loss: bigint } {
  const projected = runStress(input);
  // When the member already defaults, preserve the projected timing of its
  // recovery. Otherwise a hypothetical default starts at the current time.
  const failed = projected.defaults.some(item => item.member === member)
    ? projected
    : runStress({ ...input, forceDefault: member });
  const saved = runStress({ ...input, rescued: member, forceDefault: undefined });
  const savedDefaults = new Set(saved.defaults.map(item => item.member));
  const members = failed.defaults.map(item => item.member)
    .filter(address => address !== member && !savedDefaults.has(address));
  const totalLoss = (result: StressResult) =>
    [...result.lossByCreditor.values()].reduce((sum, amount) => sum + amount, 0n);
  return { members, loss: positive(totalLoss(failed) - totalLoss(saved)) };
}

export function bridgeEffect(input: StressInput, member: Address, amount: bigint, dueAt: number) {
  const horizonSec = Math.max(input.horizonSec ?? 600,
    dueAt + input.gracePeriod + (input.recoveryDelaySec ?? 90) - input.nowSec);
  const baseline = { ...input, horizonSec };
  const before = runStress(baseline);
  const after = simulate({ ...baseline, bridges: [...(input.bridges ?? []), { member, amount, dueAt }] });
  const bridgeId = after.bridgeIds[after.bridgeIds.length - 1];
  const afterDefaults = new Set(after.result.defaults.map(item => item.member));
  return {
    pDefaultBefore: before.defaults.some(item => item.member === member) ? 1 as const : 0 as const,
    pDefaultAfter: afterDefaults.has(member) ? 1 as const : 0 as const,
    cascadeAvoided: before.defaults.map(item => item.member)
      .filter(address => address !== member && !afterDefaults.has(address)),
    repaid: after.paidNormally.has(bridgeId),
  };
}
