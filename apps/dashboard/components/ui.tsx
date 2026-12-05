'use client';
import type { ReactNode } from 'react';
import { NA, shortHex } from '../lib/format';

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
  if (ok === null || ok === undefined) return <span className="text-dim" title="could not read">…</span>;
  return ok
    ? <span className="text-accent font-bold" title="verified">✓</span>
    : <span className="text-danger font-bold" title="failed">✗</span>;
}

export function LoadingState({ label = 'reading from chain…' }: { label?: string }) {
  return <div className="state font-mono text-[12px]">{label}</div>;
}

export function ErrorState({ error }: { error: string }) {
  return <div className="state error">could not read: {error}</div>;
}

export function EmptyState({ label }: { label: string }) {
  return <div className="state">{label}</div>;
}
