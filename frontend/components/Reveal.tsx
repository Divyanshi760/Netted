import type { ReactNode } from 'react';

/** Thin layout wrapper. Kept as a named component so sections read clearly and
 *  so an entrance animation could be reintroduced later in one place, but it
 *  never hides content: whatever it wraps renders immediately (SSR and no-JS). */
export function Reveal({
  children,
  className = '',
  as: Tag = 'div',
}: {
  children: ReactNode;
  className?: string;
  as?: 'div' | 'section';
}) {
  return <Tag className={className}>{children}</Tag>;
}
