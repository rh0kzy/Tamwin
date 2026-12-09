'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { Icon } from '@/components/Icon';
import { useStore } from '@/components/StoreProvider';
import { Code, DesignNotes, ScreenHead, Strip, SyncChip } from '@/components/ui';
import { useLang } from '@/lib/i18n';
import { formatLedgerTime, formatSigned } from '@/lib/replay';
import { createTextCollator, matchesArabicSearch } from '@/lib/searchArabic';
import { validateAppendInput, type AppendValidationCode } from '@/lib/store/validate';
import type { EventType, SyncState } from '@/lib/types';

type Filter = 'all' | EventType;

/** All five spec §5 event types (replay.ts keeps its original 4-type UI constant). */
const ALL_EVENT_TYPES: EventType[] = ['receipt', 'issue', 'transfer', 'adjust', 'expire'];

interface LedgerRow {
  id: string;
  time: string;
  item: string;
  /** Arabic item name, searched alongside the French display name. */
  itemAr: string;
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
  const { lang, t } = useLang();
  const langName = (d: { nameAr: string; nameFr: string }) =>
    lang === 'ar' ? d.nameAr : d.nameFr;
  const { ready, error, events, items, depots, replayResult, appendEvent, refresh } =
    useStore();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [formType, setFormType] = useState<EventType>('receipt');
  const [destDepotId, setDestDepotId] = useState('');
  const [itemId, setItemId] = useState('');
  const [qty, setQty] = useState('');
  const [actor, setActor] = useState('');
  const [refDoc, setRefDoc] = useState('');
  const [note, setNote] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<string, string>>>({});
  const [formSummaryError, setFormSummaryError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const clearField = (key: string): void => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setFormSummaryError('');
  };

  const effectiveItemId =
    itemId && items.some((item) => item.id === itemId) ? itemId : (items[0]?.id ?? '');

  const rows = useMemo<LedgerRow[]>(() => {
    const nameById = new Map(items.map((item) => [item.id, item.nameFr]));
    const nameArById = new Map(items.map((item) => [item.id, item.nameAr]));
    return events.map((e) => ({
      id: e.id,
      time: formatLedgerTime(e.occurredAt),
      item: nameById.get(e.itemId) ?? e.itemId,
      itemAr: nameArById.get(e.itemId) ?? '',
      type: e.type,
      qtySigned: e.qtySigned,
      actor: e.actor,
      ref: e.refDoc,
      // Outbox flag from the store: synced only once the hub marks it.
      state: (e.synced ? 'synced' : 'local') as SyncState,
    }));
  }, [events, items]);

  // Arabic-tolerant search (T3, lib/searchArabic): diacritics/tatweel
  // stripped, alef/ة/ى variants folded, Latin lower-cased. Both item
  // names (FR + AR) are searched so an Arabic query finds the row.
  const filtered = useMemo(() => {
    return rows.filter((e) => {
      const okType = filter === 'all' || e.type === filter;
      const okSearch =
        matchesArabicSearch(e.item, search) ||
        matchesArabicSearch(e.itemAr, search) ||
        matchesArabicSearch(e.ref, search) ||
        matchesArabicSearch(e.actor, search) ||
        matchesArabicSearch(e.id, search);
      return okType && okSearch;
    });
  }, [filter, rows, search]);

  // Item lists sorted with the UI-language collator (Arabic labels in
  // Arabic order when lang=ar, French order otherwise) instead of raw
  // code-unit order.
  const labelCollator = useMemo(
    () => createTextCollator(lang === 'ar' ? 'ar' : 'fr'),
    [lang],
  );
  const sortedItems = useMemo(
    () =>
      [...items].sort((a, b) =>
        labelCollator.compare(
          lang === 'ar' ? a.nameAr : a.nameFr,
          lang === 'ar' ? b.nameAr : b.nameFr,
        ),
      ),
    [items, labelCollator, lang],
  );
  const sortedByItem = useMemo(
    () =>
      replayResult
        ? [...replayResult.byItem].sort((a, b) => labelCollator.compare(a.itemName, b.itemName))
        : [],
    [replayResult, labelCollator],
  );

  const filters: Filter[] = ['all', ...ALL_EVENT_TYPES];

  const errorFor = (
    code: AppendValidationCode,
  ): { field: string | null; msg: string } => {
    switch (code) {
      case 'insufficient':
        return { field: 'qty', msg: t('store.insufficient') };
      case 'reason':
        return { field: 'note', msg: t('store.reasonRequired') };
      case 'dest':
        return { field: 'dest', msg: t('store.destRequired') };
      case 'qty':
        return { field: 'qty', msg: t('store.err.qty') };
      case 'actor':
        return { field: 'actor', msg: t('store.err.actor') };
      case 'ref':
        return { field: 'ref', msg: t('store.err.ref') };
      case 'item':
        return { field: 'item', msg: t('store.err.item') };
      default:
        return { field: null, msg: t('store.formError') };
    }
  };

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const qtyValue = Number(qty);
    const depotId = depots[0]?.id;
    // Outflows are checked against the SOURCE depot cell, not the global
    // per-item balance (S-6 destination credits live in another depot).
    const onHand =
      replayResult?.byDepotItem?.find(
        (r) => r.itemId === effectiveItemId && r.depotId === depotId,
      )?.onHand ??
      replayResult?.byItem.find((r) => r.itemId === effectiveItemId)?.onHand ??
      0;
    const effectiveDestDepotId =
      formType === 'transfer'
        ? destDepotId &&
          destDepotId !== depotId &&
          depots.some((d) => d.id === destDepotId)
          ? destDepotId
          : ''
        : null;
    // Form-path guard (see lib/store/validate.ts): signs the quantity per
    // type, requires ref everywhere and a motif for adjust/expire, and
    // BLOCKS issue/transfer/expire above current on-hand.
    const validation = validateAppendInput({
      type: formType,
      qty: qtyValue,
      onHand,
      actor,
      refDoc,
      note,
      itemExists: items.some((item) => item.id === effectiveItemId),
      depotExists: Boolean(depotId),
      sourceDepotId: depotId,
      destDepotId: formType === 'transfer' ? effectiveDestDepotId || null : null,
      destDepotExists: Boolean(effectiveDestDepotId),
    });
    if (!validation.ok || !depotId) {
      const mapped = validation.ok
        ? { field: null, msg: t('store.formError') }
        : errorFor(validation.code);
      if (mapped.field) {
        setFieldErrors({ [mapped.field]: mapped.msg });
        setFormSummaryError('');
        document.getElementById(`led-${mapped.field}`)?.focus();
      } else {
        setFieldErrors({});
        setFormSummaryError(mapped.msg);
      }
      return;
    }
    setSubmitting(true);
    setFieldErrors({});
    setFormSummaryError('');
    try {
      await appendEvent({
        depotId,
        destDepotId: formType === 'transfer' ? effectiveDestDepotId : null,
        itemId: effectiveItemId,
        type: formType,
        qtySigned: validation.qtySigned,
        refDoc: refDoc.trim(),
        actor: actor.trim(),
        note: note.trim(),
      });
      setQty('');
      setRefDoc('');
      setNote('');
      setSavedMsg(t('led.saved'));
    } catch {
      setFieldErrors({});
      setFormSummaryError(t('store.formError'));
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
            <p style={{ fontSize: 12, marginBottom: 8 }} aria-hidden="true">{t('form.requiredHint')}</p>
            {savedMsg ? (
              <p role="status" style={{ fontWeight: 700, marginBottom: 10 }}>
                {savedMsg}
              </p>
            ) : null}
            {Object.keys(fieldErrors).length > 0 || formSummaryError ? (
              <div className="error-summary" role="alert" tabIndex={-1} id="led-error-summary">
                <p>{t('form.errorSummaryTitle')}</p>
                <ul>
                  {Object.entries(fieldErrors).map(([field, msg]) => (
                    <li key={field}>
                      <a href={`#led-${field}`}>{msg}</a>
                    </li>
                  ))}
                  {formSummaryError ? <li>{formSummaryError}</li> : null}
                </ul>
              </div>
            ) : null}
            <form onSubmit={onSubmit} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
              <label style={labelStyle}>
                {t('form.type')} <span aria-hidden="true">*</span>
                <select
                  id="led-type"
                  style={controlStyle}
                  value={formType}
                  onChange={(e) => setFormType(e.target.value as EventType)}
                >
                  {ALL_EVENT_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(`type.${type}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label style={labelStyle}>
                {t('form.item')} <span aria-hidden="true">*</span>
                <select
                  id="led-item"
                  aria-required={true}
                  style={controlStyle}
                  value={effectiveItemId}
                  onChange={(e) => {
                    setItemId(e.target.value);
                    clearField('item');
                  }}
                  aria-invalid={fieldErrors.item ? true : undefined}
                  aria-describedby={fieldErrors.item ? 'led-item-error' : undefined}
                >
                  {sortedItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      <bdi dir="auto">{langName(item)}</bdi>
                    </option>
                  ))}
                </select>
                {fieldErrors.item ? (
                  <span id="led-item-error" className="field-error">{fieldErrors.item}</span>
                ) : null}
              </label>
              {formType === 'transfer' ? (
                <label style={labelStyle}>
                  {t('form.destDepot')} <span aria-hidden="true">*</span>
                  <select
                    id="led-dest"
                    aria-required={true}
                    style={controlStyle}
                    value={destDepotId}
                    onChange={(e) => {
                      setDestDepotId(e.target.value);
                      clearField('dest');
                    }}
                    required
                    aria-invalid={fieldErrors.dest ? true : undefined}
                    aria-describedby={fieldErrors.dest ? 'led-dest-error' : undefined}
                  >
                    <option value="">{t('form.destDepot')}</option>
                    {depots
                      .filter((d) => d.id !== depots[0]?.id)
                      .map((depot) => (
                        <option key={depot.id} value={depot.id}>
                          {langName(depot)}
                        </option>
                      ))}
                  </select>
                  {fieldErrors.dest ? (
                    <span id="led-dest-error" className="field-error">{fieldErrors.dest}</span>
                  ) : null}
                </label>
              ) : null}
              <label style={labelStyle}>
                {formType === 'adjust' ? t('form.qtySigned') : t('form.qty')} <span aria-hidden="true">*</span>
                <input
                  id="led-qty"
                  aria-required={true}
                  style={controlStyle}
                  type="number"
                  min={formType === 'adjust' ? undefined : '1'}
                  step="1"
                  inputMode="numeric"
                  value={qty}
                  onChange={(e) => {
                    setQty(e.target.value);
                    clearField('qty');
                  }}
                  aria-invalid={fieldErrors.qty ? true : undefined}
                  aria-describedby={fieldErrors.qty ? 'led-qty-error' : undefined}
                />
                {fieldErrors.qty ? (
                  <span id="led-qty-error" className="field-error">{fieldErrors.qty}</span>
                ) : null}
              </label>
              <label style={labelStyle}>
                {t('form.actor')} <span aria-hidden="true">*</span>
                <input
                  id="led-actor"
                  aria-required={true}
                  style={controlStyle}
                  type="text"
                  value={actor}
                  onChange={(e) => {
                    setActor(e.target.value);
                    clearField('actor');
                  }}
                  aria-invalid={fieldErrors.actor ? true : undefined}
                  aria-describedby={fieldErrors.actor ? 'led-actor-error' : undefined}
                />
                {fieldErrors.actor ? (
                  <span id="led-actor-error" className="field-error">{fieldErrors.actor}</span>
                ) : null}
              </label>
              <label style={labelStyle}>
                {t('form.ref')} <span aria-hidden="true">*</span>
                <input
                  id="led-ref"
                  aria-required={true}
                  style={controlStyle}
                  type="text"
                  value={refDoc}
                  onChange={(e) => {
                    setRefDoc(e.target.value);
                    clearField('ref');
                  }}
                  aria-invalid={fieldErrors.ref ? true : undefined}
                  aria-describedby={fieldErrors.ref ? 'led-ref-error' : undefined}
                />
                {fieldErrors.ref ? (
                  <span id="led-ref-error" className="field-error">{fieldErrors.ref}</span>
                ) : null}
              </label>
              <label style={labelStyle}>
                {t('form.note')}{(formType === 'adjust' || formType === 'expire') ? <span aria-hidden="true">*</span> : null}
                <input
                  id="led-note"
                  aria-required={formType === 'adjust' || formType === 'expire' ? true : undefined}
                  style={controlStyle}
                  type="text"
                  value={note}
                  onChange={(e) => {
                    setNote(e.target.value);
                    clearField('note');
                  }}
                  aria-invalid={fieldErrors.note ? true : undefined}
                  aria-describedby={fieldErrors.note ? 'led-note-error' : undefined}
                />
                {fieldErrors.note ? (
                  <span id="led-note-error" className="field-error">{fieldErrors.note}</span>
                ) : null}
              </label>
              <button type="submit" className="btn primary" disabled={submitting}>
                {t('form.submit')}
              </button>
            </form>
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
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('col.time')}</th>
                  <th className="col-ulid">{t('col.event')}</th>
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
                    <td className="cell-meta" data-label={t('col.time')}>
                      <bdi className="num" dir="ltr">{e.time}</bdi>
                    </td>
                    <td className="cell-meta cell-ulid col-ulid" data-label={t('col.event')}>
                      <Code>{e.id}</Code>
                    </td>
                    <td className="cell-title">
                      <Code>{e.item}</Code>
                    </td>
                    <td className="cell-type">
                      <span className={`chip ${e.qtySigned >= 0 ? 'ok' : 'bad'}`}>{t(`type.${e.type}`)}</span>
                    </td>
                    <td className="num cell-qty" dir="ltr">{formatSigned(e.qtySigned)}</td>
                    <td className="cell-meta" data-label={t('col.actor')}>
                      <Code>{e.actor}</Code>
                    </td>
                    <td className="cell-meta" data-label={t('col.ref')}>
                      <Code>{e.ref}</Code>
                    </td>
                    <td className="cell-state">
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
                {ALL_EVENT_TYPES.map((type) => (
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
                    {sortedByItem.map((row) => (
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
