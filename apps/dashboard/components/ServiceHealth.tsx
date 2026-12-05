'use client';
import { config } from '../lib/config';
import { usePolling } from '../lib/usePolling';

const services = Object.entries(config.services).filter(([, url]) => url);

async function readHealth() {
  return Promise.all(services.map(async ([name, url]) => {
    try {
      const res = await fetch(`${url.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(3_000) });
      return { name, online: res.ok };
    } catch {
      return { name, online: false };
    }
  }));
}

function ConfiguredServices() {
  const { data } = usePolling(readHealth, 60_000);
  return <div className="text-muted text-[13px]">
    {data ? data.map(({ name, online }) => `${name}: ${online ? 'online' : 'unavailable'}`).join(' · ') : 'Checking configured services'}
  </div>;
}

export function ServiceHealth() {
  return services.length ? <ConfiguredServices /> : null;
}
