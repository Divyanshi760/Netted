import { fleetCatalog, forecast, type Config, type Schedule } from '@netted/shared';

export const labels: readonly string[] = fleetCatalog.map(member => member.label);

export function createForecastProducts(config: Config) {
  async function schedule(): Promise<Schedule> {
    if (!config.INTERNAL_SECRET) throw new Error('Missing schedule credentials');
    const response = await fetch(new URL('/internal/schedule', config.AGENTS_INTERNAL_URL), {
      headers: { 'x-internal-secret': config.INTERNAL_SECRET }, signal: AbortSignal.timeout(5_000), redirect: 'error',
    });
    if (!response.ok) throw new Error('Schedule unavailable');
    return await response.json() as Schedule;
  }

  const predict = (state: Schedule, label: string, now: number) => forecast(state, label, config.ENS_PARENT, now, {
    noise: config.FORECAST_NOISE_PCT / 100, miss: config.FORECAST_MISS_PROB,
  });

  return {
    async single(label: string) {
      return predict(await schedule(), label, Math.floor(Date.now() / 1000));
    },
    async bulk() {
      const state = await schedule();
      const now = Math.floor(Date.now() / 1000);
      return { asOf: now, forecasts: labels.map(label => predict(state, label, now)) };
    },
  };
}
