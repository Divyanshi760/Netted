'use client';
import { useEffect, useRef, useState, useCallback } from 'react';

export type Async<T> = { data: T | null; error: string | null; loading: boolean; updatedAt: number | null; refresh: () => void };
type PollState<T> = Omit<Async<T>, 'refresh'>;

/** Retain the last good read and back off on failures. Only one request per poller runs at a time. */
export function usePolling<T>(fetcher: () => Promise<T>, intervalMs: number): Async<T> {
  const [state, setState] = useState<PollState<T>>({ data: null, error: null, loading: true, updatedAt: null });
  const fetchRef = useRef(fetcher);
  const retryRef = useRef<() => void>(() => {});
  useEffect(() => { fetchRef.current = fetcher; }, [fetcher]);

  useEffect(() => {
    let active = true;
    let running = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function run() {
      if (!active || running) return;
      clearTimeout(timer);
      running = true;
      setState(s => ({ ...s, loading: true }));
      try {
        const data = await fetchRef.current();
        failures = 0;
        if (active) setState({ data, error: null, loading: false, updatedAt: Date.now() });
      } catch (error) {
        failures++;
        const message = error instanceof Error ? error.message : 'The endpoint did not respond.';
        if (active) setState(s => ({ ...s, error: message, loading: false }));
      } finally {
        running = false;
        if (active) timer = setTimeout(run, Math.min(intervalMs * 2 ** Math.min(failures, 5), Math.max(intervalMs, 120_000)));
      }
    }
    retryRef.current = () => { void run(); };
    void run();
    return () => { active = false; clearTimeout(timer); retryRef.current = () => {}; };
  }, [intervalMs]);

  const refresh = useCallback(() => retryRef.current(), []);
  return { ...state, refresh };
}
