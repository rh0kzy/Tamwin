'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { useConflict } from '@/components/ConflictModal';
import { Icon } from '@/components/Icon';
import { useStore } from '@/components/StoreProvider';
import { Code, DesignNotes, ScreenHead, Strip, SyncChip } from '@/components/ui';
import { CONFLICT } from '@/lib/fixtures';
import { useLang } from '@/lib/i18n';
import { formatLedgerTime, formatSigned } from '@/lib/replay';
import type { SyncState } from '@/lib/types';

interface QueueRow {
  key: string;
  itemLabel: string;
  typeKey: string;
  owner: string;
  action: string;
  chipCls: 'bad' | 'warn' | 'neutral' | 'ok';
  syncState: SyncState;
  opensConflict?: boolean;
}

/**
 * Dashboard (P0): every figure is derived from the local LedgerStore
 * replay — no fixture dashboard data is read here. The one remaining
 * fixture reference is the sample conflict card (CONFLICT.reference);
 * real conflicts arrive with the hub slice, its resolution already
 * writes to the ledger (see ConflictModal).
 */
export default function DashboardPage() {
  const { lang, t } = useLang();
  const { openConflict } = useConflict();
  const { ready, error, events, items, requests, replayResult } = useStore();
  const num = (n: number) => n.toLocaleString('fr-FR');

  const derived = useMemo(() => {
    const onHandByItem = new Map(
      (replayResult?.byItem ?? []).map((r) => [r.itemId, r.onHand]),
    );
    const itemName = (id: string) => {
      const item = items.find((i) => i.id === id);
      return item ? (lang === 'ar' ? item.nameAr : item.nameFr) : id;
    };
    const lastEventFor = (itemId: string) =>
      [...events].reverse().find((e) => e.itemId === itemId);

    const lowItems = items.filter(
      (item) => (onHandByItem.get(item.id) ?? 0) <= (item.minStock ?? 0),
    );
    const stockPositive = (replayResult?.byItem ?? []).reduce(
      (acc, r) => acc + Math.max(0, r.onHand),
      0,
    );
    const openRequests = requests.filter(
      (r) => r.status === 'planned' || r.status === 'waiting',
    );
    const waitingRequests = openRequests.filter((r) => r.status === 'waiting');
    const pending = events.filter((e) => !e.synced).length;
    const recent = [...events].reverse().slice(0, 6);

    const queue: QueueRow[] = [
      ...lowItems.map((item): QueueRow => {
        const onHand = onHandByItem.get(item.id) ?? 0;
        const last = lastEventFor(item.id);
        return {
          key: `low-${item.id}`,
          itemLabel: itemName(item.id),
          typeKey: 'q.stocklow',
          owner: last?.actor ?? '—',
          action: t('dash.actionOrder'),
          chipCls: onHand < 0 ? 'bad' : 'warn',
          syncState: last?.synced ? 'synced' : 'local',
        };
      }),
      ...waitingRequests.map((r): QueueRow => ({
        key: `req-${r.id}`,
        itemLabel: `${lang === 'ar' ? r.unitAr : r.unitFr} (${r.id})`,
        typeKey: 'q.reqlate',
        owner: r.createdBy || '—',
        action: t('dash.actionSeeRequests'),
        chipCls: 'warn',
        syncState: 'local',
      })),
      {
        key: 'conflict',
        itemLabel: CONFLICT.reference,
        typeKey: 'q.conflict',
        owner: '—',
        action: t('conf.pickB'),
        chipCls: 'bad',
        syncState: 'local',
        opensConflict: true,
      },
      ...(pending > 0
        ? [
            {
              key: 'pending',
              itemLabel: t('kpi.events'),
              typeKey: 'q.syncerr',
              owner: '—',
              action: t('dash.actionSyncPending'),
              chipCls: 'warn',
              syncState: 'local',
            } satisfies QueueRow,
          ]
        : []),
    ];

    return {
      lowItems,
      stockPositive,
      openRequests,
      waitingRequests,
      pending,
      recent,
      queue,
      eventCount: replayResult?.eventCount ?? events.length,
      itemName,
    };
  }, [events, items, lang, requests, replayResult, t]);

  return (
    <section className="screen" id="screen-dashboard">
      <ScreenHead title={t('dash.title')} sub={t('dash.sub')} />
      <Strip>
        {t('dash.stripState')}
        {ready ? (
          <>
            {' · '}
            <span className="num" dir="ltr">{num(derived.openRequests.length)}</span>{' '}
            {t('dash.stripOpen')}
            {' · '}
            <span className="num" dir="ltr">{num(derived.pending)}</span>{' '}
            {t('dash.stripPending')}
            {' · '}
            <span className="num" dir="ltr">{num(derived.lowItems.length)}</span>{' '}
            {t('dash.stripLow')}
          </>
        ) : null}
      </Strip>

      {error ? (
        <div className="section" role="alert">
          <p>{t('store.error')}</p>
          <p>
            <Code>{error}</Code>
          </p>
        </div>
      ) : null}
      {!ready && !error ? <p role="status">{t('store.loading')}</p> : null}

      {ready && !error ? (
        <>
          <div className="kpis">
            <div className="kpi">
              <div className="top">
                <Icon id="icon-package" />
                <span className="chip ok" style={{ marginInlineStart: 'auto' }}>
                  <span className="statusdot ok" />
                  {t('kpi.stock')}
                </span>
              </div>
              {/* Sum of positive per-item balances from replay — replaces the
                  mockup's fixture 3124, which matched no ledger data. */}
              <div className="numbig num" dir="ltr">{num(derived.stockPositive)}</div>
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
              <div className="numbig num" dir="ltr">{num(derived.lowItems.length)}</div>
              <div className="label">{t('kpi.lowLabel')}</div>
              <div className="delta down">
                {derived.lowItems.length > 0
                  ? derived.lowItems
                      .map((item) => (lang === 'ar' ? item.nameAr : item.nameFr))
                      .join(', ')
                  : t('dash.kpiLowNone')}
              </div>
            </div>
            <div className="kpi">
              <div className="top">
                <Icon id="icon-truck" variant="stroke" />
                <span className="chip ok" style={{ marginInlineStart: 'auto' }}>
                  <span className="statusdot ok" />
                  {t('kpi.open')}
                </span>
              </div>
              <div className="numbig num" dir="ltr">{num(derived.openRequests.length)}</div>
              <div className="label">{t('kpi.openLabel')}</div>
              <div className="delta up">
                <span className="num" dir="ltr">{num(derived.waitingRequests.length)}</span>{' '}
                {t('reqState.waiting')}
              </div>
            </div>
            <div className="kpi">
              <div className="top">
                <Icon id="icon-sync" variant="stroke" />
                <span className="chip ok" style={{ marginInlineStart: 'auto' }}>
                  <span className="statusdot ok" />
                  {t('kpi.events')}
                </span>
              </div>
              <div className="numbig num" dir="ltr">{num(derived.eventCount)}</div>
              <div className="label">{t('kpi.eventsLabel')}</div>
              <div className="delta up">
                <span className="num" dir="ltr">{num(derived.pending)}</span>{' '}
                {t('dash.kpiEventsDelta')}
              </div>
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
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t('col.item')}</th>
                    <th>{t('col.type')}</th>
                    <th className="col-owner">{t('col.owner')}</th>
                    <th>{t('col.action')}</th>
                    <th>{t('col.state')}</th>
                  </tr>
                </thead>
                <tbody>
                  {derived.queue.map((row) => (
                    <tr key={row.key}>
                      <td className="cell-title">
                        <Code>{row.itemLabel}</Code>
                      </td>
                      <td className="cell-type">
                        <span className={`chip ${row.chipCls}`}>{t(row.typeKey)}</span>
                      </td>
                      <td className="cell-meta col-owner" data-label={t('col.owner')}>
                        <Code>{row.owner}</Code>
                      </td>
                      <td className="cell-action">
                        {row.opensConflict ? (
                          <button type="button" className="btn sm ghost" onClick={openConflict}>
                            {row.action}
                          </button>
                        ) : (
                          row.action
                        )}
                      </td>
                      <td className="cell-state">
                        <SyncChip state={row.syncState} label={t(`state.${row.syncState}`)} />
                      </td>
                    </tr>
                  ))}
                  {derived.queue.length === 0 ? (
                    <tr>
                      <td colSpan={5}>{t('dash.queueEmpty')}</td>
                    </tr>
                  ) : null}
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
              <table className="data-table">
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
                  {derived.recent.map((e) => (
                    <tr key={e.id}>
                      <td className="cell-meta" data-label={t('col.time')}>
                        <bdi className="num" dir="ltr">{formatLedgerTime(e.occurredAt)}</bdi>
                      </td>
                      <td className="cell-type">{t(`type.${e.type}`)}</td>
                      <td className="cell-title">
                        <Code>{derived.itemName(e.itemId)}</Code>
                      </td>
                      <td className="num cell-qty" dir="ltr">{formatSigned(e.qtySigned)}</td>
                      <td className="cell-meta" data-label={t('col.ref')}>
                        <Code>{e.refDoc}</Code>
                      </td>
                      <td className="cell-state">
                        <SyncChip
                          state={e.synced ? 'synced' : 'local'}
                          label={t(e.synced ? 'state.synced' : 'state.local')}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : null}

      <DesignNotes
        items={[
          { lead: t('notes.dash.1.lead'), body: t('notes.dash.1.body') },
          { lead: t('notes.dash.2.lead'), body: t('notes.dash.2.body') },
          { lead: t('notes.dash.3.lead'), body: t('notes.dash.3.body') },
        ]}
      />
    </section>
  );
}
