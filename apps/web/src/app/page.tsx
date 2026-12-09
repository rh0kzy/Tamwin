'use client';

import Link from 'next/link';
import { useConflict } from '@/components/ConflictModal';
import { Icon } from '@/components/Icon';
import { Code, DesignNotes, ScreenHead, Strip, SyncChip } from '@/components/ui';
import { DASHBOARD, EVENTS } from '@/lib/fixtures';
import { useLang } from '@/lib/i18n';
import { formatSigned } from '@/lib/replay';

export default function DashboardPage() {
  const { lang, t } = useLang();
  const { openConflict } = useConflict();
  const { kpi, queue } = DASHBOARD;
  const recent = EVENTS.slice(0, 6);
  const num = (n: number) => n.toLocaleString('fr-FR');

  const stateLabel = (s: string) =>
    s === 'bad' ? t('state.failed') : s === 'warn' ? t('state.queued') : t('state.synced');

  return (
    <section className="screen" id="screen-dashboard">
      <ScreenHead title={t('dash.title')} sub={t('dash.sub')} />
      <Strip>{t('dash.strip')}</Strip>

      <div className="kpis">
        <div className="kpi">
          <div className="top">
            <Icon id="icon-package" />
            <span className="chip ok" style={{ marginInlineStart: 'auto' }}>
              <span className="statusdot ok" />
              {t('kpi.stock')}
            </span>
          </div>
          <div className="numbig num" dir="ltr">{num(kpi.stock)}</div>
          <div className="label">{t('kpi.stockLabel')}</div>
          <div className="delta up">{t('kpi.stockDelta')}</div>
        </div>
        <div className="kpi">
          <div className="top">
            <Icon id="icon-alert-triangle" variant="stroke" />
            <span className="chip bad" style={{ marginInlineStart: 'auto' }}>
              <span className="statusdot bad" />
              {t('kpi.low')}
            </span>
          </div>
          <div className="numbig num" dir="ltr">{num(kpi.low)}</div>
          <div className="label">{t('kpi.lowLabel')}</div>
          <div className="delta down">{t('kpi.lowDelta')}</div>
        </div>
        <div className="kpi">
          <div className="top">
            <Icon id="icon-truck" variant="stroke" />
            <span className="chip ok" style={{ marginInlineStart: 'auto' }}>
              <span className="statusdot ok" />
              {t('kpi.open')}
            </span>
          </div>
          <div className="numbig num" dir="ltr">{num(kpi.open)}</div>
          <div className="label">{t('kpi.openLabel')}</div>
          <div className="delta up">{t('kpi.openDelta')}</div>
        </div>
        <div className="kpi">
          <div className="top">
            <Icon id="icon-user-check" variant="stroke" />
            <span className="chip ok" style={{ marginInlineStart: 'auto' }}>
              <span className="statusdot ok" />
              {t('kpi.fleet')}
            </span>
          </div>
          <div className="numbig num" dir="ltr">{num(kpi.fleet)}</div>
          <div className="label">{t('kpi.fleetLabel')}</div>
          <div className="delta up">{t('kpi.fleetDelta')}</div>
        </div>
      </div>

      <div className="section">
        <div className="sec-head">
          <h2>{t('dash.queue')}</h2>
          <Link href="/ledger" className="btn primary sm">
            {t('dash.clear')}
          </Link>
        </div>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>{t('col.item')}</th>
                <th>{t('col.type')}</th>
                <th>{t('col.owner')}</th>
                <th>{t('col.action')}</th>
                <th>{t('col.state')}</th>
              </tr>
            </thead>
            <tbody>
              {queue.map((row) => (
                <tr key={row.item}>
                  <td>
                    <Code>{row.item}</Code>
                  </td>
                  <td>
                    <span className={`chip ${row.state}`}>{t(row.typeKey)}</span>
                  </td>
                  <td>
                    <Code>{row.owner}</Code>
                  </td>
                  <td>
                    {row.opensConflict ? (
                      <button type="button" className="btn sm ghost" onClick={openConflict}>
                        {row.action[lang]}
                      </button>
                    ) : (
                      row.action[lang]
                    )}
                  </td>
                  <td>
                    <span className={`chip ${row.state}`}>{stateLabel(row.state)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="section">
        <div className="sec-head">
          <h2>{t('dash.recent')}</h2>
          <Link href="/ledger" className="btn sm">
            {t('dash.all')}
          </Link>
        </div>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>{t('col.time')}</th>
                <th>{t('col.event')}</th>
                <th>{t('col.item')}</th>
                <th>{t('col.qty')}</th>
                <th>{t('col.ref')}</th>
                <th>{t('col.state')}</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((e) => (
                <tr key={e.id}>
                  <td>
                    <bdi className="num" dir="ltr">{e.time}</bdi>
                  </td>
                  <td>{t(`type.${e.type}`)}</td>
                  <td>
                    <Code>{e.item}</Code>
                  </td>
                  <td className="num" dir="ltr">{formatSigned(e.qtySigned)}</td>
                  <td>
                    <Code>{e.ref}</Code>
                  </td>
                  <td>
                    <SyncChip state={e.state} label={t(`state.${e.state}`)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <DesignNotes>
        <li>
          <b>Exceptions d&apos;abord.</b> Pas de graphiques d&apos;accueil : la file d&apos;action répond à « que dois-je faire
          maintenant ? » avant toute analyse.
        </li>
        <li>
          <b>Le statut n&apos;est jamais la couleur seule.</b> Chaque puce = icône + libellé texte, lisible daltonien et en
          plein soleil.
        </li>
        <li>
          <b>Palette blanc + vert dépôt.</b> Un seul accent (vert), réservé aux actions principales et aux états OK ; le
          rouge est réservé aux vraies exceptions.
        </li>
      </DesignNotes>
    </section>
  );
}
