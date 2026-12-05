import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Instrument_Sans, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const instrument = Instrument_Sans({
  subsets: ['latin'],
  variable: '--font-instrument',
  display: 'swap',
});

const mono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-jbmono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Netted | Agent credit and debt clearing',
  description: 'AI agents buy services on credit and settle less in cash by clearing circular debt on Hedera.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${instrument.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
