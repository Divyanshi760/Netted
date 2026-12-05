'use client';
import { useEffect, useRef, useState, useCallback } from 'react';

export type Async<T> = { data: T | null; error: string | null; loading: boolean; updatedAt: number | null };

/**
 * Poll an async fetcher on an interval. Read-only: a failed fetch sets `error` but keeps the last
 * good `data` so a transient RPC blip never blanks the screen. Ignores stale in-flight results.
 */
export function usePolling<T>(fetcher: () => Promise<T>, intervalMs: number): Async<T> & { refresh: () => void } {
  const [state, setState] = useState<Async<T>>({ data: null, error: null, loading: true, updatedAt: null });
  const gen = useRef(0);
  const fn = useRef(fetcher);
  fn.current = fetcher;

  const run = useCallback(async () => {
    const my = ++gen.current;
    setState((s) => ({ ...s, loading: true }));
    try {
      const data = await fn.current();
      if (my === gen.current) setState({ data, error: null, loading: false, updatedAt: Date.now() });
    } catch (e) {
      if (my === gen.current) setState((s) => ({ ...s, error: (e as Error)?.message ?? 'failed', loading: false }));
    }
  }, []);

  useEffect(() => {
    run();
    const id = setInterval(run, intervalMs);
    return () => clearInterval(id);
  }, [run, intervalMs]);

  return { ...state, refresh: run };
}
