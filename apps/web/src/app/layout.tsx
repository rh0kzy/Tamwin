import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ConflictModal, ConflictProvider } from '@/components/ConflictModal';
import { IconSprite } from '@/components/Icon';
import { Shell } from '@/components/Shell';
import { LangProvider } from '@/lib/i18n';
import './globals.css';

export const metadata: Metadata = {
  title: 'Tamwin — Gestion de stock de dépôt',
  description:
    'Offline-first depot stock and resupply prototype (sample fixture data). Arabic and French, RTL.',
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icon.svg' },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr" dir="ltr" suppressHydrationWarning>
      <body>
        <IconSprite />
        <LangProvider>
          <ConflictProvider>
            <Shell>{children}</Shell>
            <ConflictModal />
          </ConflictProvider>
        </LangProvider>
      </body>
    </html>
  );
}
