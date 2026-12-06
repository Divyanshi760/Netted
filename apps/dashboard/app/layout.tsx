import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Inter, Instrument_Sans, JetBrains_Mono } from 'next/font/google';
import './styles.css';

// Reference scheme (ghostlabshq.xyz): Instrument Sans for tight grotesque display, Inter for body,
// JetBrains Mono for every technical / on-chain value and diagram label.
const display = Instrument_Sans({ subsets: ['latin'], variable: '--font-display', display: 'swap' });
const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-jetbrains', display: 'swap' });

export const metadata: Metadata = {
  title: 'Netted | Credit and clearing for AI agents',
  description: 'Netted lets autonomous agents buy services on collateral-backed credit and clear shared debt before settling on Hedera testnet.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${inter.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
