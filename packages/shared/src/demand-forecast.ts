import { createHash } from 'node:crypto';

export interface Schedule {
  startedAt?: number;
  seed?: number;
  expectedBacklog?: { role: string; amount: string; atSec: number };
  revenueResumes?: Record<string, number>;
  marketPayments: { role: string; amount: string; payableAt: number; held: boolean }[];
}

export function forecast(schedule: Schedule, label: string, parent: string, now: number,
  { noise = 0.15, miss = 0.10 } = {}) {
  const totals = new Map<number, bigint>();
  for (const payment of schedule.marketPayments) {
    if (payment.role !== label) continue;
    const resume = schedule.revenueResumes?.[label];
    if (payment.held && resume === undefined) continue;
    const at = Math.max(now, payment.payableAt, payment.held ? resume! : now);
    totals.set(at, (totals.get(at) ?? 0n) + BigInt(payment.amount));
  }
  const backlog = schedule.expectedBacklog;
  if (backlog?.role === label && now < backlog.atSec) {
    const queued = totals.get(backlog.atSec) ?? 0n;
    if (queued < BigInt(backlog.amount)) totals.set(backlog.atSec, BigInt(backlog.amount));
  }
  const events = [...totals].sort(([a], [b]) => a - b).flatMap(([at, amount]) => {
    const draw = createHash('sha256').update(`${schedule.seed ?? 1}:${label}:${at - (schedule.startedAt ?? 0)}`).digest();
    const sample = (offset: number) => draw.readUInt32BE(offset) / 2 ** 32;
    if (sample(0) < miss && now < at + 60) return [];
    const atSec = Math.max(now, at + (noise ? Math.round((2 * sample(4) - 1) * 15) : 0));
    if (atSec > now + 600) return [];
    const pct = BigInt(Math.round(noise * 10_000));
    const factor = BigInt(Math.round((2 * sample(8) - 1) * Number(pct)));
    return [{ atSec, expected: (amount * (10_000n + factor) / 10_000n).toString(),
      low: (amount * (10_000n - pct) / 10_000n).toString(), high: (amount * (10_000n + pct) / 10_000n).toString() }];
  });
  return {
    asOf: now, agent: `${label}.${parent}`, events,
    inflows: [60, 120, 300, 600].map(horizonSec => ({ horizonSec, expected: events
      .filter(event => event.atSec <= now + horizonSec).reduce((sum, event) => sum + BigInt(event.expected), 0n).toString() })),
    confidence: events.length ? 'medium' : 'low', method: 'schedule+noise',
  };
}
