'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLang } from '@/lib/i18n';
import { useStore } from './StoreProvider';
import { Icon } from './Icon';
import { RegisterSW } from './RegisterSW';

interface NavItem {
  href: string;
  screen: string;
  labelKey: string;
  icon: string;
  count?: number;
}

export const LAST_SYNC_KEY = 'tamwin-last-sync';
export const LAST_SYNC_EVENT = 'tamwin-last-sync-change';

export function Shell({ children }: { children: ReactNode }) {
  const { lang, setLang, t } = useLang();
  const pathname = usePathname();
  // Store-backed counts (P0): ledger/requests totals and the pending
  // badge come from the local store + outbox flag, never fixtures.
  const { ready, events, requests, depots } = useStore();
  const pending = events.filter((e) => !e.synced).length;
  const depot = depots[0];
  const depotName = depot ? (lang === 'ar' ? depot.nameAr : depot.nameFr) : t('side.depot');

  // Truthful sync cluster: connectivity from navigator.onLine (+
  // online/offline listeners), pending from the store outbox flag,
  // last-successful-sync persisted by SyncPanel in localStorage.
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [lastSync, setLastSync] = useState<string>('');
  useEffect(() => {
    const readLast = (): void => {
      try {
        setLastSync(window.localStorage.getItem(LAST_SYNC_KEY) ?? '');
      } catch {
        setLastSync('');
      }
    };
    readLast();
    const goOnline = (): void => setOnline(true);
    const goOffline = (): void => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    window.addEventListener(LAST_SYNC_EVENT, readLast);
    window.addEventListener('storage', readLast);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
      window.removeEventListener(LAST_SYNC_EVENT, readLast);
      window.removeEventListener('storage', readLast);
    };
  }, []);

  const lastSyncLabel = lastSync
    ? new Intl.DateTimeFormat(lang === 'ar' ? 'ar-DZ' : 'fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(lastSync))
    : '—';

  // Sticky sidebar offset: measure the (possibly two-row) topbar and
  // expose its height as --topbar-h so no nav item hides under it.
  const topbarRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = topbarRef.current;
    if (!el) return;
    const apply = (): void => {
      document.documentElement.style.setProperty('--topbar-h', `${el.offsetHeight}px`);
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    window.addEventListener('resize', apply);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', apply);
    };
  }, []);

  // Keep the active mobile chip in view inside the chip row only.
  useEffect(() => {
    document
      .querySelector('.mobilenav-chip[aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [pathname]);

  const nav: NavItem[] = [
    { href: '/', screen: 'dashboard', labelKey: 'nav.dashboard', icon: 'icon-layout-dashboard' },
    {
      href: '/ledger',
      screen: 'ledger',
      labelKey: 'nav.ledger',
      icon: 'icon-package',
      count: ready ? events.length : undefined,
    },
    {
      href: '/requests',
      screen: 'requests',
      labelKey: 'nav.requests',
      icon: 'icon-truck',
      count: ready ? requests.length : undefined,
    },
    { href: '/voucher', screen: 'voucher', labelKey: 'nav.voucher', icon: 'icon-printer' },
    {
      href: '/import-export',
      screen: 'import-export',
      labelKey: 'nav.importExport',
      icon: 'icon-sync',
    },
  ];

  const syncState = !online ? 'offline' : pending > 0 ? 'warn' : 'online';
  const syncWord = !online ? t('sync.offline') : t('sync.online');

  return (
    <>
      <RegisterSW />
      <a className="skip-link" href="#main-content">
        {t('common.skipToMain')}
      </a>
      <header className="topbar" ref={topbarRef}>
        <div className="brand">
          {/* Plain <img>: /logo.png is precached by sw.js for offline use; next/image optimization is not. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="mark" src="/logo.png" alt="" width={40} height={40} aria-hidden="true" />
          <div className="brandtext">
            <div className="name">{t('app.name')}</div>
            <div className="sub">{t('app.sub')}</div>
          </div>
        </div>
        <div className="synccluster">
          <span className={`badge ${syncState}`} title={t('sync.last')}>
            <Icon id={online ? 'icon-sync' : 'icon-wifi-off'} variant="stroke" />
            <span className="lbl">
              <b>{syncWord}</b>
            </span>
            <span className="sep">·</span>
            <span className="lbl">{t('sync.pending')}</span>
            <span className="val num" dir="ltr">
              {ready ? pending : '—'}
            </span>
            <span className="sep synclast">·</span>
            <span className="lbl synclast">{t('sync.last')}</span>
            <span className="val num synclast" dir="ltr">
              {lastSyncLabel}
            </span>
          </span>
          <div className="langtoggle" role="group" aria-label={t('common.languageGroup')}>
            <button type="button" aria-pressed={lang === 'fr'} onClick={() => setLang('fr')}>
              FR
            </button>
            <button type="button" aria-pressed={lang === 'ar'} onClick={() => setLang('ar')}>
              العربية
            </button>
          </div>
          <span className="protochip">{t('proto.label')}</span>
        </div>
      </header>

      <nav className="mobilenav" aria-label={t('common.navigation')}>
        {nav.map((item) => {
          const active = pathname === item.href;
          return (
            <Link
              key={item.screen}
              href={item.href}
              className="mobilenav-chip"
              aria-current={active ? 'page' : undefined}
            >
              <Icon id={item.icon} variant={item.screen === 'dashboard' ? 'fill' : 'stroke'} />
              <span>{t(item.labelKey)}</span>
            </Link>
          );
        })}
      </nav>

      <div className="shell">
        <nav className="sidebar" aria-label={t('common.navigation')}>
          {nav.map((item) => {
            const active = pathname === item.href;
            return (
              <Link
                key={item.screen}
                href={item.href}
                className="navbtn"
                aria-current={active ? 'page' : undefined}
              >
                <Icon id={item.icon} variant={item.screen === 'dashboard' ? 'fill' : 'stroke'} />
                <span>{t(item.labelKey)}</span>
                {item.count !== undefined ? <span className="count num" dir="ltr">{item.count}</span> : null}
              </Link>
            );
          })}
          <div className="sidebox">
            <p className="sidebox-title">{depotName}</p>
            <div className="switchrow">
              <span className="grow">{t('side.status')}</span>
              <span className="chip ok">{t('side.open')}</span>
            </div>
            <div className="switchrow" style={{ marginTop: 8 }}>
              <span className="grow">{t('side.mode')}</span>
              <span className="chip neutral">{t('side.local')}</span>
            </div>
          </div>
        </nav>

        <main id="main-content" tabIndex={-1}>
          {children}
        </main>
      </div>
    </>
  );
}
