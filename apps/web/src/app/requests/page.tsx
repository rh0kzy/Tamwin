'use client';

import { useMemo } from 'react';
import { useConflict } from '@/components/ConflictModal';
import { useStore } from '@/components/StoreProvider';
import { Code, DesignNotes, ScreenHead, Strip } from '@/components/ui';
import { CORRIDOR, TRUCKS } from '@/lib/fixtures';
import { useLang } from '@/lib/i18n';

/**
 * Requests table is store-backed (P0): rows come from the requests /
 * drop_points tables seeded once from fixtures. The corridor schematic
 * and truck load sheets remain fixture sample data — real routing is
 * the parallel planner slice's job, and the strip below says so.
 */
export default function RequestsPage() {
  const { lang, t } = useLang();
  const { openConflict } = useConflict();
  const { ready, error, requests, dropPoints } = useStore();

  const dropLabelById = useMemo(
    () =>
      new Map(
        dropPoints.map((d) => [d.id, lang === 'ar' ? d.labelAr : d.labelFr]),
      ),
    [dropPoints, lang],
  );

  return (
    <section className="screen" id="screen-requests">
      <ScreenHead title={t('req.title')} sub={t('req.sub')} />
      <Strip tone="warn">{t('req.strip')}</Strip>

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
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>{t('col.req')}</th>
                <th>{t('col.unit')}</th>
                <th>{t('col.drop')}</th>
                <th>{t('col.prio')}</th>
                <th>{t('col.need')}</th>
                <th>{t('col.state')}</th>
                <th>{t('col.action')}</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((r) => {
                const prioCls =
                  r.priority === 'urgent' ? 'bad' : r.priority === 'high' ? 'warn' : 'neutral';
                return (
                  <tr key={r.id}>
                    <td>
                      <Code>{r.id}</Code>
                    </td>
                    <td>{lang === 'ar' ? r.unitAr : r.unitFr}</td>
                    <td>{dropLabelById.get(r.dropPointId) ?? r.dropPointId}</td>
                    <td>
                      <span className={`chip ${prioCls}`}>{t(`prio.${r.priority}`)}</span>
                    </td>
                    <td>{lang === 'ar' ? r.neededByAr : r.neededByFr}</td>
                    <td>
                      <span className={`chip ${r.status === 'planned' ? 'ok' : 'neutral'}`}>
                        {t(`reqState.${r.status}`)}
                      </span>
                    </td>
                    <td>
                      <button type="button" className="btn sm" onClick={openConflict}>
                        {t('req.plan')}
                      </button>
                    </td>
                  </tr>
                );
              })}
              {requests.length === 0 ? (
                <tr>
                  <td colSpan={7}>{t('req.empty')}</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : null}

      {/* Corridor schematic: never mirrored (dir=ltr), numbers/codes stay LTR. */}
      <div className="mapwrap" dir="ltr">
        <svg viewBox="0 0 700 260" preserveAspectRatio="xMidYMid meet" role="img" aria-label={t('map.aria')}>
          <defs>
            <marker id="arrow" markerWidth="10" markerHeight="10" refX="9" refY="3" orient="auto">
              <path d="M0,0 L0,6 L9,3 z" fill="#167A4A" />
            </marker>
          </defs>
          <polyline
            points={CORRIDOR.polyline}
            fill="none"
            stroke="#9FC6D2"
            strokeWidth="14"
            strokeLinecap="round"
          />
          <polyline
            points={CORRIDOR.polyline}
            fill="none"
            stroke="#167A4A"
            strokeWidth="4"
            strokeLinecap="round"
            markerEnd="url(#arrow)"
          />
          {CORRIDOR.stops.map((s) => (
            <g key={s.n}>
              <circle cx={s.x} cy={s.y} r={s.r} fill={s.n === 1 ? '#167A4A' : s.n <= 4 ? '#0E5A36' : '#5B6770'} />
              <text x={s.x} y={s.y + 25} className="stoplbl" textAnchor="middle">
                {s.n}
              </text>
              <text
                x={s.x}
                y={s.y + 48}
                className="stoplbl"
                style={{ fontSize: 10, fill: '#5B6770' }}
                textAnchor="middle"
              >
                {s.label}
              </text>
            </g>
          ))}
          <text x="40" y="242" className="stoplbl" style={{ fontSize: 11, fill: '#5B6770' }}>
            {t('map.corridorLabel')}
          </text>
        </svg>
        <div className="routeleg" style={{ padding: '0 12px 10px' }}>
          {t('req.map')}
        </div>
      </div>

      <div className="section" style={{ marginTop: 18 }}>
        <div className="sec-head">
          <h2>{t('req.loads')}</h2>
        </div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {TRUCKS.map((tr) => {
            const pct = Math.round((tr.usedKg / tr.capacityKg) * 100);
            return (
              <div
                key={tr.id}
                style={{
                  flex: '1 1 230px',
                  border: '1px solid var(--line)',
                  borderRadius: 'var(--radius)',
                  padding: 12,
                  background: 'var(--surface)',
                  boxShadow: 'var(--shadow)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                  <div style={{ fontWeight: 800 }}>
                    <Code>{tr.id}</Code>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }} className="num" dir="ltr">
                    {tr.capacityKg.toLocaleString('fr-FR')} kg
                  </div>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
                  <bdi dir="ltr">{tr.stops.join(' → ')}</bdi>
                </div>
                <div
                  style={{ background: '#EEF2F1', height: 8, borderRadius: 4, overflow: 'hidden', marginBottom: 6 }}
                  role="img"
                  aria-label={`${pct}%`}
                >
                  <div style={{ background: 'var(--green)', width: `${pct}%`, height: '100%' }} />
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  <span className="num" dir="ltr">
                    {tr.usedKg.toLocaleString('fr-FR')} / {tr.capacityKg.toLocaleString('fr-FR')} kg
                  </span>{' '}
                  · <span className="num" dir="ltr">{tr.eta}</span>
                </div>
                <div
                  style={{
                    marginTop: 8,
                    fontSize: 12,
                    borderTop: '1px solid var(--line)',
                    paddingTop: 8,
                    color: 'var(--green-dark)',
                    fontWeight: 700,
                  }}
                >
                  {tr.why[lang]}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <DesignNotes
        items={[
          { lead: t('notes.requests.1.lead'), body: t('notes.requests.1.body') },
          { lead: t('notes.requests.2.lead'), body: t('notes.requests.2.body') },
          { lead: t('notes.requests.3.lead'), body: t('notes.requests.3.body') },
        ]}
      />
    </section>
  );
}
