'use client';

import { useEffect, useRef, type ReactNode } from 'react';

export function LandingReveals({ children }: { children: ReactNode }) {
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const main = mainRef.current;
    if (!main || !('IntersectionObserver' in window)) return;

    const targets = Array.from(main.querySelectorAll<HTMLElement>('[data-reveal]'))
      .filter(element => element.getBoundingClientRect().top >= window.innerHeight);

    const observer = new IntersectionObserver(entries => {
      let index = 0;
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting || !(target instanceof HTMLElement)) continue;
        target.style.setProperty('--reveal-delay', `${Math.min(index++, 4) * 60}ms`);
        target.dataset.reveal = 'visible';
        observer.unobserve(target);
      }
    }, { rootMargin: '0px 0px -24px 0px' });

    for (const target of targets) {
      target.dataset.reveal = 'pending';
      observer.observe(target);
    }

    return () => {
      observer.disconnect();
      for (const target of targets) {
        target.dataset.reveal = '';
        target.style.removeProperty('--reveal-delay');
      }
    };
  }, []);

  return <main id="main" ref={mainRef}>{children}</main>;
}
