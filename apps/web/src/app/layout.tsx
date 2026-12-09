import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ConflictModal, ConflictProvider } from '@/components/ConflictModal';
import { IconSprite } from '@/components/Icon';
import { Shell } from '@/components/Shell';
import { StoreProvider } from '@/components/StoreProvider';
import { LangProvider } from '@/lib/i18n';
import messages from '@/lib/messages.json';
import './globals.css';

// Server-rendered metadata defaults to French; the in-app AR/FR toggle
// (LangProvider) governs everything rendered in the UI itself.
const fr = (key: string): string =>
  (messages as Record<string, { fr: string; ar: string }>)[key]?.fr ?? key;

export const metadata: Metadata = {
  title: `${fr('app.name')} — ${fr('app.sub')}`,
  description: fr('meta.description'),
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icon-192.png', apple: '/apple-touch-icon.png' },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr" dir="ltr" suppressHydrationWarning>
      <body>
        <IconSprite />
        <LangProvider>
          <StoreProvider>
            <ConflictProvider>
              <Shell>{children}</Shell>
              <ConflictModal />
            </ConflictProvider>
          </StoreProvider>
        </LangProvider>
      </body>
    </html>
  );
}
