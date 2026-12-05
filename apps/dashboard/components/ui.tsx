'use client';
import { useState, type ReactNode } from 'react';
import { isoUtc, NA, shortHex } from '../lib/format';
import type { Async } from '../lib/usePolling';

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="eyebrow">{children}</p>;
}

export function PanelHead({ title, desc, meta }: { title: string; desc: string; meta?: ReactNode }) {
  return (
    <div className="panel-heading">
      <div>
        <h2>{title}</h2>
        <p>{desc}</p>
      </div>
      {meta && <div className="panel-meta">{meta}</div>}
    </div>
  );
}

/** External link with the ↗ affordance. Every on-chain fact routes through this. */
export function Ext({ href, children, className = '' }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a className={`link ext ${className}`} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export function Na() {
  return <span className="italic text-dim">{NA}</span>;
}

/** Monospace hex that links to its explorer; falls back to "not available". */
export function HexLink({ value, href, lead = 6, tail = 4 }: { value?: string | null; href?: string; lead?: number; tail?: number }) {
  if (!value) return <Na />;
  const label = shortHex(value, lead, tail);
  return href ? <Ext href={href} className="font-mono text-[12px]">{label}</Ext> : <span className="font-mono text-[12px]">{label}</span>;
}

export function StatusPill({ status }: { status?: string | null }) {
  if (!status) return <Na />;
  return <span className={`pill ${status}`}>{status.replace('_', ' ')}</span>;
}

export function Check({ ok }: { ok: boolean | null | undefined }) {
  if (ok === null || ok === undefined) return <span className="text-dim">Unavailable</span>;
  return ok
    ? <span className="text-accent font-bold" role="img" aria-label="Verified" title="Verified">✓</span>
    : <span className="text-danger font-bold" role="img" aria-label="Failed" title="Failed">✗</span>;
}

export function LoadingState({ label = 'Reading chain data' }: { label?: string }) {
  return <div className="state" role="status"><div className="read-skeleton" aria-hidden="true" />{label}</div>;
}

export function ErrorState({ error, retry, loading }: { error: string; retry?: () => void; loading?: boolean }) {
  const message = /429|rate limit/i.test(error) ? 'The endpoint is rate-limiting requests.' : 'This source is temporarily unavailable.';
  return <div className="state error" role="status">
    <span>{message}</span>
    {retry && <button type="button" className="read-retry" disabled={loading} onClick={retry}>{loading ? 'Retrying' : 'Retry'}</button>}
  </div>;
}

export function ReadStatus({ read }: { read: Async<unknown> }) {
  if (read.updatedAt === null) return null;
  return <div className="read-status">
    <span>{read.error ? 'Showing last successful read' : 'Last successful read'} · <time dateTime={new Date(read.updatedAt).toISOString()}>{isoUtc(Math.floor(read.updatedAt / 1000))}</time></span>
    {read.error && <button type="button" className="read-retry" disabled={read.loading} onClick={read.refresh}>{read.loading ? 'Retrying' : 'Retry'}</button>}
  </div>;
}

export function CopyValue({ value, label }: { value: string; label: string }) {
  const [message, setMessage] = useState('');
  async function copy() {
    try { await navigator.clipboard.writeText(value); setMessage('Copied'); }
    catch { setMessage('Copy unavailable'); }
  }
  return <span className="copy-value">
    <button type="button" className="read-retry" aria-label={`Copy ${label}`} onClick={copy}>Copy</button>
    <span role="status">{message}</span>
  </span>;
}

export function EmptyState({ label }: { label: string }) {
  return <div className="state">{label}</div>;
}
