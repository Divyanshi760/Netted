import type { Config } from '@netted/shared';

export function watchEconomy(config: Config, handlers: {
  paid: (seller: string, amount: bigint) => void;
  scenario: (phase: 'started' | 'ended', data: Record<string, unknown>) => void;
}) {
  return async function run() {
    for (;;) {
      try {
        const response = await fetch(new URL('/events', config.AGENTS_URL), { headers: { accept: 'text/event-stream' } });
        if (!response.ok || !response.body) throw new Error('Economy stream unavailable');
        let pending = '';
        for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
          pending += chunk.replace(/\r/g, '');
          let end: number;
          while ((end = pending.indexOf('\n\n')) !== -1) {
            const event = pending.slice(0, end);
            pending = pending.slice(end + 2);
            const value = event.split('\n').find(line => line.startsWith('data:'))?.slice(5);
            if (!value) continue;
            const { type, data } = JSON.parse(value);
            if (type === 'market.paid' && typeof data.seller === 'string' && /^\d+$/.test(data.amount)) {
              handlers.paid(data.seller, BigInt(data.amount));
            } else if (type === 'scenario.started' || type === 'scenario.ended') {
              handlers.scenario(type === 'scenario.started' ? 'started' : 'ended', data);
            }
          }
          if (pending.length > 64_000) throw new Error('Economy stream exceeded frame limit');
        }
      } catch { /* reconnect after a service restart or interrupted stream */ }
      await new Promise(resolve => setTimeout(resolve, 5_000).unref());
    }
  };
}
