'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { EVENTS, REQUESTS } from '@/lib/fixtures';
import { useLang } from '@/lib/i18n';
import { Icon } from './Icon';
import { RegisterSW } from './RegisterSW';

interface NavItem {
  href: string;
  screen: string;
  labelKey: string;
  icon: string;
  count?: number;
}

export function Shell({ children }: { children: ReactNode }) {
  const { lang, setLang, t } = useLang();
  const pathname = usePathname();
  const pending = EVENTS.filter((e) => e.state === 'queued' || e.state === 'failed').length;

  const nav: NavItem[] = [
    { href: '/', screen: 'dashboard', labelKey: 'nav.dashboard', icon: 'icon-layout-dashboard' },
    { href: '/ledger', screen: 'ledger', labelKey: 'nav.ledger', icon: 'icon-package', count: EVENTS.length },
    { href: '/requests', screen: 'requests', labelKey: 'nav.requests', icon: 'icon-truck', count: REQUESTS.length },
    { href: '/voucher', screen: 'voucher', labelKey: 'nav.voucher', icon: 'icon-printer' },
  ];

  return (
    <>
      <RegisterSW />
      <div className="topbar">
        <div className="brand">
          <div className="mark icon-lg" aria-hidden="true" style={{ color: '#fff' }}>
            <Icon id="icon-home" size="lg" />
          </div>
          <div>
            <div className="name">{t('app.name')}</div>
            <div className="sub">{t('app.sub')}</div>
          </div>
        </div>
        <div className="synccluster">
          <span className="badge offline" title={t('sync.offline')}>
            <Icon id="icon-wifi-off" variant="stroke" />
            <span className="lbl">
              <b>{t('sync.offline')}</b>
            </span>
            <span className="sep">·</span>
            <span className="val">{t('sync.unsaved')}</span>
          </span>
          <span className="badge online" title={t('sync.last')}>
            <Icon id="icon-sync" variant="stroke" />
            <span className="lbl">{t('sync.last')}</span>
            <span className="sep">·</span>
            <span className="val">—</span>
          </span>
          <span className={`badge ${pending > 0 ? 'warn' : 'online'}`} title={t('sync.pending')}>
            <Icon id="icon-sync" variant="stroke" />
            <span className="lbl">{t('sync.pending')}</span>
            <span className="val num" dir="ltr">
              {pending}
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
      </div>

      <div className="shell">
        <aside className="sidebar" aria-label={t('common.navigation')}>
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
            <h3>{t('side.depot')}</h3>
            <div className="switchrow">
              <span className="grow">{t('side.status')}</span>
              <span className="chip ok">{t('side.open')}</span>
            </div>
            <div className="switchrow" style={{ marginTop: 8 }}>
              <span className="grow">{t('side.mode')}</span>
              <span className="chip neutral">{t('side.local')}</span>
            </div>
          </div>
        </aside>

        <main>{children}</main>
      </div>
    </>
  );
}
