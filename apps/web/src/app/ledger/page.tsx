'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { Icon } from '@/components/Icon';
import { useStore } from '@/components/StoreProvider';
import { Code, DesignNotes, ScreenHead, Strip, SyncChip } from '@/components/ui';
import { useLang } from '@/lib/i18n';
import { EVENT_TYPES, formatLedgerTime, formatSigned } from '@/lib/replay';
import type { EventType, SyncState } from '@/lib/types';

type Filter = 'all' | EventType;
type FormType = 'receipt' | 'issue';

interface LedgerRow {
  id: string;
  time: string;
  item: string;
  type: EventType;
  qtySigned: number;
  actor: string;
  ref: string;
  state: SyncState;
}

const controlStyle = {
  minHeight: 44,
  padding: '9px 10px',
  border: '1px solid var(--line)',
  borderRadius: 8,
  background: 'var(--surface)',
  color: 'var(--ink)',
  font: 'inherit',
  fontSize: 14,
} as const;

const labelStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  fontWeight: 700,
  fontSize: 13,
} as const;

export default function LedgerPage() {
  const { t } = useLang();
  const { ready, error, events, items, depots, replayResult, syncedIds, appendEvent, refresh } =
    useStore();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [formType, setFormType] = useState<FormType>('receipt');
  const [itemId, setItemId] = useState('');
  const [qty, setQty] = useState('');
  const [actor, setActor] = useState('S. Belkadi');
  const [refDoc, setRefDoc] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const effectiveItemId =
    itemId && items.some((item) => item.id === itemId) ? itemId : (items[0]?.id ?? '');

  const rows = useMemo<LedgerRow[]>(() => {
    const nameById = new Map(items.map((item) => [item.id, item.nameFr]));
    return events.map((e) => ({
      id: e.id,
      time: formatLedgerTime(e.occurredAt),
      item: nameById.get(e.itemId) ?? e.itemId,
      type: e.type,
      qtySigned: e.qtySigned,
      actor: e.actor,
      ref: e.refDoc,
      state: syncedIds.has(e.id) ? 'synced' : 'local',
    }));
  }, [events, items, syncedIds]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((e) => {
      const okType = filter === 'all' || e.type === filter;
      const okSearch =
        !q ||
        e.item.toLowerCase().includes(q) ||
        e.ref.toLowerCase().includes(q) ||
        e.actor.toLowerCase().includes(q) ||
        e.id.toLowerCase().includes(q);
      return okType && okSearch;
    });
  }, [filter, rows, search]);

  const filters: Filter[] = ['all', ...EVENT_TYPES];

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const qtyValue = Number(qty);
    const depotId = depots[0]?.id;
    if (
      !depotId ||
      !effectiveItemId ||
      !Number.isInteger(qtyValue) ||
      qtyValue <= 0 ||
      actor.trim() === '' ||
      refDoc.trim() === ''
    ) {
      setFormError(t('store.formError'));
      return;
    }
    setSubmitting(true);
    setFormError('');
    try {
      await appendEvent({
        depotId,
        itemId: effectiveItemId,
        type: formType,
        qtySigned: formType === 'receipt' ? qtyValue : -qtyValue,
        refDoc: refDoc.trim(),
        actor: actor.trim(),
      });
      setQty('');
      setRefDoc('');
    } catch {
      setFormError(t('store.formError'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="screen" id="screen-ledger">
      <ScreenHead title={t('led.title')} sub={t('led.sub')} />
      <Strip>{t('led.strip')}</Strip>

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
          <div className="section">
            <div className="sec-head">
              <h2>{t('ledger.appendTitle')}</h2>
            </div>
            <form onSubmit={onSubmit} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
              <label style={labelStyle}>
                {t('form.type')}
                <select
                  style={controlStyle}
                  value={formType}
                  onChange={(e) => setFormType(e.target.value as FormType)}
                >
                  <option value="receipt">{t('type.receipt')}</option>
                  <option value="issue">{t('type.issue')}</option>
                </select>
              </label>
              <label style={labelStyle}>
                {t('form.item')}
                <select style={controlStyle} value={effectiveItemId} onChange={(e) => setItemId(e.target.value)}>
                  {items.map((item) => (
                    <option key={item.id} value={item.id}>
                      <bdi dir="ltr">{item.nameFr}</bdi>
                    </option>
                  ))}
                </select>
              </label>
              <label style={labelStyle}>
                {t('form.qty')}
                <input
                  style={controlStyle}
                  type="number"
                  min="1"
                  step="1"
                  inputMode="numeric"
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                />
              </label>
              <label style={labelStyle}>
                {t('form.actor')}
                <input style={controlStyle} type="text" value={actor} onChange={(e) => setActor(e.target.value)} />
              </label>
              <label style={labelStyle}>
                {t('form.ref')}
                <input style={controlStyle} type="text" value={refDoc} onChange={(e) => setRefDoc(e.target.value)} />
              </label>
              <button type="submit" className="btn primary" disabled={submitting}>
                {t('form.submit')}
              </button>
            </form>
            {formError ? (
              <p role="alert" style={{ marginTop: 10 }}>
                {formError}
              </p>
            ) : null}
          </div>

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

          {replayResult ? (
            <div className="section">
              <div className="sec-head">
                <h2>{t('led.replay')}</h2>
                <button
                  type="button"
                  className="btn primary sm"
                  onClick={() => {
                    void refresh();
                  }}
                >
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
                      {formatSigned(replayResult.byType[type])}
                    </div>
                  </div>
                ))}
                <div className="kpi" style={{ borderTop: '2px solid var(--green)' }}>
                  <div className="label">{t('led.total')}</div>
                  <div className="numbig num" dir="ltr" style={{ fontSize: 22 }}>
                    {formatSigned(replayResult.grandNet)}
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
                    {replayResult.byItem.map((row) => (
                      <tr key={row.itemId}>
                        <td>
                          <Code>{row.itemName}</Code>
                        </td>
                        <td className="num" dir="ltr">{formatSigned(row.onHand)}</td>
                        <td className="num" dir="ltr">{row.eventCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p style={{ fontSize: 12, marginTop: 8 }}>
                {t('proto.label')} · <span className="num" dir="ltr">{replayResult.eventCount}</span> {t('col.event')}
              </p>
            </div>
          ) : null}
        </>
      ) : null}

      <DesignNotes
        items={[
          { lead: t('notes.ledger.1.lead'), body: t('notes.ledger.1.body') },
          { lead: t('notes.ledger.2.lead'), body: t('notes.ledger.2.body') },
          { lead: t('notes.ledger.3.lead'), body: t('notes.ledger.3.body') },
        ]}
      />
    </section>
  );
}
