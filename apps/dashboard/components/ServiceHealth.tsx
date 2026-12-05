'use client';
import { useEffect, useState } from 'react';
import { config } from '../lib/config';

/**
 * Optional: ping each configured service's /health. Read-only mode works with every service down,
 * so these indicators report service status only. Unconfigured and unreachable services read "offline".
 */
export function ServiceHealth() {
  const entries = Object.entries(config.services).filter(([, url]) => url);
  const [up, setUp] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (entries.length === 0) return;
    let alive = true;
    const ping = async () => {
      const results = await Promise.all(
        entries.map(async ([name, url]) => {
          try {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 3000);
            const res = await fetch(`${url.replace(/\/$/, '')}/health`, { signal: ctrl.signal });
            clearTimeout(t);
            return [name, res.ok] as const;
          } catch {
            return [name, false] as const;
          }
        }),
      );
      if (alive) setUp(Object.fromEntries(results));
    };
    ping();
    const id = setInterval(ping, 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [entries.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (entries.length === 0) return null;

  return (
    <div className="flex gap-2.5 flex-wrap">
      {entries.map(([name]) => (
        <span key={name} className="inline-flex items-center gap-1.5 font-mono text-[11.5px] px-2.5 py-1 rounded-full border border-edge text-muted bg-surface">
          <span className={`w-1.5 h-1.5 rounded-full ${up[name] ? 'bg-accent' : 'bg-dim'}`} />
          {name} {up[name] ? 'online' : 'offline'}
        </span>
      ))}
    </div>
  );
}
