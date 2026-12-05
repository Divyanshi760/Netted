import Link from 'next/link';
import type { ReactNode } from 'react';

export function Brand({ href = '/' }: { href?: string }) {
  return (
    <Link href={href} className="netted-brand" aria-label="Netted home">
      <span className="netted-mark" aria-hidden="true" /> Netted
    </Link>
  );
}

export function SiteHeader({
  nav,
  cta,
}: {
  nav: ReadonlyArray<readonly [label: string, href: string]>;
  cta: ReactNode;
}) {
  return (
    <header id="top" className="netted-header">
      <div className="netted-shell netted-header-inner">
        <Brand />
        <nav aria-label="Main navigation">
          {nav.map(([label, href]) => <a key={href} href={href}>{label}</a>)}
        </nav>
        {cta}
      </div>
    </header>
  );
}
