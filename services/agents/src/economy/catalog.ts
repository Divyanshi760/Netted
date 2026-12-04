export const services = {
  writer: { report: [30, ['analysis', 'charts', 'editing']], brief: [1, []], 'deep-brief': [10, []] },
  analyst: { analysis: [10, ['web-data', 'fin-data']] },
  sage: { analysis: [12, ['brief', 'fin-data']] },
  scout: { 'web-data': [3, ['translation']] },
  quant: { 'fin-data': [4, ['web-data']] },
  render: { charts: [5, ['fin-data']] },
  translate: { translation: [2, ['brief']] },
  editor: { editing: [3, ['translation']] },
} as const;

export type Role = keyof typeof services;
type Offer = readonly [number, readonly string[]];
export const units = (value: number) => BigInt(value) * 1_000_000n;

export function offer(role: string, service: string): Offer | undefined {
  if (!Object.hasOwn(services, role)) return;
  const byService: Record<string, Offer> = services[role as Role];
  return Object.hasOwn(byService, service) ? byService[service] : undefined;
}

export const marketPrices = new Map([['report', units(30)], ['charts', units(8)]]);
