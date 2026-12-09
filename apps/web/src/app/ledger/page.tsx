'use client';

import { useMemo, useState } from 'react';
import { Icon } from '@/components/Icon';
import { Code, DesignNotes, ScreenHead, Strip, SyncChip } from '@/components/ui';
import { EVENTS } from '@/lib/fixtures';
import { useLang } from '@/lib/i18n';
import { EVENT_TYPES, formatSigned, replay } from '@/lib/replay';
import type { EventType } from '@/lib/types';

type Filter = 'all' | EventType;

export default function LedgerPage() {
  const { t } = useLang();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [replayTick, setReplayTick] = useState(0);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return EVENTS.filter((e) => {
      const okType = filter === 'all' || e.type === filter;
      const okSearch =
        !q ||
        e.item.toLowerCase().includes(q) ||
        e.ref.toLowerCase().includes(q) ||
        e.actor.toLowerCase().includes(q) ||
        e.id.toLowerCase().includes(q);
      return okType && okSearch;
    });
  }, [filter, search]);

  // Replay always recomputes from the full immutable event list (M-2);
  // the button below bumps replayTick to re-run the same pure computation.
  const result = useMemo(() => {
    void replayTick;
    return replay(EVENTS);
  }, [replayTick]);

  const filters: Filter[] = ['all', ...EVENT_TYPES];

  return (
    <section className="screen" id="screen-ledger">
      <ScreenHead title={t('led.title')} sub={t('led.sub')} />
      <Strip>{t('led.strip')}</Strip>

      <div className="inputwrap" style={{ maxWidth: 340 }}>
        <Icon id="icon-search" variant="stroke" />
        <input
          id="ledSearch"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('led.search')}
          aria-label={t('led.search')}
        />
      </div>
      <div className="tagsel" role="group" aria-label={t('col.type')}>
        {filters.map((f) => (
          <button
            key={f}
            type="button"
            className={`tag${filter === f ? ' active' : ''}`}
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
          >
            {f === 'all' ? t('led.all') : t(`type.${f}`)}
          </button>
        ))}
        <span className="chip neutral num" dir="ltr" aria-label={t('col.event')}>
          {filtered.length}
        </span>
      </div>

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>{t('col.time')}</th>
              <th>{t('col.event')}</th>
              <th>{t('col.item')}</th>
              <th>{t('col.type')}</th>
              <th>{t('col.qty')}</th>
              <th>{t('col.actor')}</th>
              <th>{t('col.ref')}</th>
              <th>{t('col.state')}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((e) => (
              <tr key={e.id}>
                <td>
                  <bdi className="num" dir="ltr">{e.time}</bdi>
                </td>
                <td>
                  <Code>{e.id}</Code>
                </td>
                <td>
                  <Code>{e.item}</Code>
                </td>
                <td>
                  <span className={`chip ${e.qtySigned >= 0 ? 'ok' : 'bad'}`}>{t(`type.${e.type}`)}</span>
                </td>
                <td className="num" dir="ltr">{formatSigned(e.qtySigned)}</td>
                <td>
                  <Code>{e.actor}</Code>
                </td>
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

      <div className="section">
        <div className="sec-head">
          <h2>{t('led.replay')}</h2>
          <button type="button" className="btn primary sm" onClick={() => setReplayTick((n) => n + 1)}>
            {t('led.recalc')}
          </button>
        </div>
        <h3 style={{ fontSize: 13 }}>{t('replay.byType')}</h3>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))',
            gap: 10,
            marginTop: 10,
          }}
        >
          {EVENT_TYPES.map((type) => (
            <div className="kpi" key={type}>
              <div className="label">{t(`type.${type}`)}</div>
              <div className="numbig num" dir="ltr" style={{ fontSize: 20 }}>
                {formatSigned(result.byType[type])}
              </div>
            </div>
          ))}
          <div className="kpi" style={{ borderTop: '2px solid var(--green)' }}>
            <div className="label">{t('led.total')}</div>
            <div className="numbig num" dir="ltr" style={{ fontSize: 22 }}>
              {formatSigned(result.grandNet)}
            </div>
          </div>
        </div>

        <h3 style={{ fontSize: 13, marginTop: 16 }}>{t('replay.byItem')}</h3>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>{t('col.item')}</th>
                <th>{t('col.qty')}</th>
                <th>{t('col.event')}</th>
              </tr>
            </thead>
            <tbody>
              {result.byItem.map((row) => (
                <tr key={row.item}>
                  <td>
                    <Code>{row.item}</Code>
                  </td>
                  <td className="num" dir="ltr">{formatSigned(row.onHand)}</td>
                  <td className="num" dir="ltr">{row.eventCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p style={{ fontSize: 12, marginTop: 8 }}>
          {t('proto.label')} · <span className="num" dir="ltr">{result.eventCount}</span> {t('col.event')}
        </p>
      </div>

      <DesignNotes>
        <li>
          <b>Source de vérité unique.</b> Pas de bouton « modifier » sur une ligne d&apos;événement : le stock dérivé est
          calculé, jamais écrit à la main.
        </li>
        <li>
          <b>Filtres réactifs.</b> Type de mouvement + recherche texte ; le compteur de ligne se met à jour à chaque clic.
        </li>
        <li>
          <b>États de synchronisation visibles sur chaque ligne</b> (synchronisé / en file / local uniquement / échec),
          jamais une boule de chargement mystérieuse.
        </li>
      </DesignNotes>
    </section>
  );
}
