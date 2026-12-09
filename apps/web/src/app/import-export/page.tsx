'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@/components/Icon';
import SyncPanel from '@/components/SyncPanel';
import { useStore } from '@/components/StoreProvider';
import { Code, ScreenHead, Strip } from '@/components/ui';
import {
  createBackup,
  exportEventsCsv,
  exportItemsCsv,
  parseItemsCsv,
  planStockEventImport,
  verifyBackup,
  type CsvRowError,
  type ImportPlan,
  type ItemsParseResult,
} from '@/lib/csv';
import { useLang } from '@/lib/i18n';
import { createUlidGenerator } from '@/lib/store/ulid';
import type { ItemRecord } from '@/lib/types';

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

function download(name: string, text: string, type: string): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * CSV import/export (P0 integration). Contract semantics: validate
 * everything first (planStockEventImport / parseItemsCsv collect ALL row
 * errors); if any error exists, show the full localized report (by error
 * CODE, never raw library English) and import NOTHING. A clean plan is
 * applied in one store batch. Items import first (upsert by sku,
 * persisting min_stock/category/shelf/weight/volume) as ONE
 * transactional batch — any failure rolls back the whole batch,
 * never a partial import — then events.
 */
export default function ImportExportPage() {
  const { lang, t } = useLang();
  const {
    ready,
    error,
    events,
    items,
    depots,
    deviceId,
    upsertItemsBatch,
    appendEventsBatch,
    refresh,
  } = useStore();

  const [itemsText, setItemsText] = useState('');
  const [itemsPlan, setItemsPlan] = useState<ItemsParseResult | null>(null);
  const [eventsText, setEventsText] = useState('');
  const [eventsPlan, setEventsPlan] = useState<ImportPlan | null>(null);
  const [targetDepotId, setTargetDepotId] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const itemsFileRef = useRef<HTMLInputElement | null>(null);
  const eventsFileRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (itemsPlan && itemsPlan.errors.length > 0)
      document.getElementById('csv-items-error-summary')?.focus();
  }, [itemsPlan]);
  useEffect(() => {
    if (eventsPlan && eventsPlan.errors.length > 0)
      document.getElementById('csv-events-error-summary')?.focus();
  }, [eventsPlan]);

  const effectiveTargetDepotId =
    targetDepotId && depots.some((d) => d.id === targetDepotId)
      ? targetDepotId
      : (depots[0]?.id ?? '');

  const errText = (e: CsvRowError): string => {
    const key = `csv.err.${e.code}`;
    const localized = t(key);
    return localized === key ? t('csv.err.generic') : localized;
  };

  const readFile = async (
    file: File | undefined,
    setter: (text: string) => void,
  ): Promise<void> => {
    if (!file) return;
    setter(await file.text());
  };

  const validateItems = (): void => {
    setItemsPlan(parseItemsCsv(itemsText));
    setStatus('');
  };

  const validateEvents = (): void => {
    setEventsPlan(
      planStockEventImport(eventsText, {
        depotId: effectiveTargetDepotId,
        items: items.map((i) => ({ id: i.id, sku: i.sku })),
        depots: depots.map((d) => ({ id: d.id, wilayaCode: d.wilayaCode, nameFr: d.nameFr })),
        originDeviceId: deviceId,
      }),
    );
    setStatus('');
  };

  const importItems = async (): Promise<void> => {
    if (!itemsPlan || itemsPlan.errors.length > 0) return;
    setBusy(true);
    try {
      const nextId = createUlidGenerator(() => Date.now());
      const records: ItemRecord[] = itemsPlan.items.map((draft) => {
        const existing = items.find((i) => i.sku === draft.sku);
        return {
          id: existing?.id ?? nextId(),
          sku: draft.sku,
          nameFr: draft.nameFr,
          nameAr: draft.nameAr,
          unit: draft.unit,
          category: draft.category ?? existing?.category ?? undefined,
          shelfLifeDays: draft.shelfLifeDays ?? existing?.shelfLifeDays ?? null,
          minStock: draft.minStock ?? existing?.minStock ?? null,
          // Never wipe a known planner weight because a sheet left it blank.
          unitWeightKg: draft.unitWeightKg ?? existing?.unitWeightKg ?? null,
          unitVolumeM3: draft.unitVolumeM3 ?? existing?.unitVolumeM3 ?? null,
        };
      });
      // One transactional batch: all items or none (store rollback).
      await upsertItemsBatch(records);
      setStatus(`${t('csv.imported')} (${itemsPlan.items.length} ${t('csv.rowsValid')})`);
      setItemsPlan(null);
      await refresh();
      // Re-validate events against the fresh item list on next click.
      setEventsPlan(null);
    } finally {
      setBusy(false);
    }
  };

  const importEvents = async (): Promise<void> => {
    if (!eventsPlan || eventsPlan.errors.length > 0) return;
    setBusy(true);
    try {
      await appendEventsBatch(eventsPlan.events);
      setStatus(
        `${t('csv.imported')} (${eventsPlan.wouldImportCount} ${t('csv.rowsValid')})`,
      );
      setEventsPlan(null);
    } finally {
      setBusy(false);
    }
  };

  const verifyRoundTrip = async (): Promise<void> => {
    const backup = await createBackup(events, { deviceId });
    const result = await verifyBackup(backup);
    setStatus(
      result.ok
        ? `${t('csv.verifiedOk')} (${result.eventCount} ${t('col.event')})`
        : t('csv.verifiedFail'),
    );
  };

  const errorTable = (errors: CsvRowError[], summaryId: string) =>
    errors.length === 0 ? null : (
      <div role="alert" className="error-summary" id={summaryId} tabIndex={-1}>
        <p style={{ fontWeight: 800 }}>{t('csv.errorsTitle')}</p>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>{t('csv.colRow')}</th>
                <th>{t('csv.colField')}</th>
                <th>{t('csv.colError')}</th>
              </tr>
            </thead>
            <tbody>
              {errors.map((e, i) => (
                <tr key={`${e.row}-${e.field ?? ''}-${e.code}-${i}`}>
                  <td className="num" dir="ltr">
                    {e.row}
                  </td>
                  <td>
                    <Code>{e.field ?? '—'}</Code>
                  </td>
                  <td>{errText(e)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );

  const itemsById = useMemo(
    () =>
      new Map(items.map((i) => [i.id, { sku: i.sku }] as const)),
    [items],
  );

  return (
    <section className="screen" id="screen-import-export">
      <ScreenHead title={t('csv.title')} sub={t('csv.sub')} />
      <Strip>{t('csv.strip')}</Strip>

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
              <h2>{t('csv.itemsTitle')}</h2>
            </div>
            <p style={{ fontSize: 13 }}>{t('csv.itemsHint')}</p>
            <textarea
              id="csv-items-text" name="itemsCsv" spellCheck={false}
              value={itemsText}
              onChange={(e) => setItemsText(e.target.value)}
              placeholder={t('csv.pastePlaceholder')}
              aria-label={t('csv.itemsTitle')}
              aria-invalid={itemsPlan && itemsPlan.errors.length > 0 ? true : undefined}
              aria-describedby={
                itemsPlan && itemsPlan.errors.length > 0 ? 'csv-items-error-summary' : undefined
              }
              rows={6}
              style={{ ...controlStyle, width: '100%', fontFamily: 'monospace' }}
              dir="ltr"
            />
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
              <button
                type="button"
                className="btn sm"
                onClick={() => itemsFileRef.current?.click()}
              >
                {t('csv.chooseFile')}
              </button>
              <input
                ref={itemsFileRef}
                type="file"
                accept=".csv,text/csv"
                hidden
                onChange={(e) => void readFile(e.target.files?.[0], setItemsText)}
              />
              <button type="button" className="btn sm" onClick={validateItems}>
                <Icon id="icon-check" variant="stroke" size="sm" />
                {t('csv.validate')}
              </button>
              <button
                type="button"
                className="btn primary sm"
                disabled={
                  busy || !itemsPlan || itemsPlan.errors.length > 0 || itemsPlan.items.length === 0
                }
                onClick={() => void importItems()}
              >
                <Icon id="icon-import" variant="stroke" size="sm" />
                {t('csv.importItems')}
              </button>
              {itemsPlan ? (
                <span role="status" style={{ fontSize: 13 }}>
                  {itemsPlan.items.length} {t('csv.rowsValid')} · {itemsPlan.totalRows}{' '}
                  {t('csv.rowsTotal')}
                </span>
              ) : null}
            </div>
            {itemsPlan ? errorTable(itemsPlan.errors, 'csv-items-error-summary') : null}
          </div>

          <div className="section">
            <div className="sec-head">
              <h2>{t('csv.eventsTitle')}</h2>
            </div>
            <p style={{ fontSize: 13 }}>{t('csv.eventsHint')}</p>
            <label style={{ ...labelStyle, maxWidth: 320, marginBottom: 10 }}>
              {t('csv.targetDepot')}
              <select
                style={controlStyle}
                value={effectiveTargetDepotId}
                onChange={(e) => setTargetDepotId(e.target.value)}
              >
                {depots.map((d) => (
                  <option key={d.id} value={d.id}>
                    {lang === 'ar' ? d.nameAr : d.nameFr}
                  </option>
                ))}
              </select>
            </label>
            <textarea
              id="csv-events-text" name="eventsCsv" spellCheck={false}
              value={eventsText}
              onChange={(e) => setEventsText(e.target.value)}
              placeholder={t('csv.pastePlaceholder')}
              aria-label={t('csv.eventsTitle')}
              aria-invalid={eventsPlan && eventsPlan.errors.length > 0 ? true : undefined}
              aria-describedby={
                eventsPlan && eventsPlan.errors.length > 0 ? 'csv-events-error-summary' : undefined
              }
              rows={6}
              style={{ ...controlStyle, width: '100%', fontFamily: 'monospace' }}
              dir="ltr"
            />
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
              <button
                type="button"
                className="btn sm"
                onClick={() => eventsFileRef.current?.click()}
              >
                {t('csv.chooseFile')}
              </button>
              <input
                ref={eventsFileRef}
                type="file"
                accept=".csv,text/csv"
                hidden
                onChange={(e) => void readFile(e.target.files?.[0], setEventsText)}
              />
              <button type="button" className="btn sm" onClick={validateEvents}>
                <Icon id="icon-check" variant="stroke" size="sm" />
                {t('csv.validate')}
              </button>
              <button
                type="button"
                className="btn primary sm"
                disabled={
                  busy ||
                  !eventsPlan ||
                  eventsPlan.errors.length > 0 ||
                  eventsPlan.wouldImportCount === 0
                }
                onClick={() => void importEvents()}
              >
                <Icon id="icon-import" variant="stroke" size="sm" />
                {t('csv.importEvents')}
              </button>
              {eventsPlan ? (
                <span role="status" style={{ fontSize: 13 }}>
                  {eventsPlan.wouldImportCount} {t('csv.rowsValid')} · {eventsPlan.totalRows}{' '}
                  {t('csv.rowsTotal')}
                </span>
              ) : null}
            </div>
            {eventsPlan ? errorTable(eventsPlan.errors, 'csv-events-error-summary') : null}
          </div>

          <div className="section">
            <div className="sec-head">
              <h2>{t('csv.exportTitle')}</h2>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn sm"
                onClick={() =>
                  download(
                    'tamwin_events_v1.csv',
                    exportEventsCsv(events, itemsById),
                    'text/csv;charset=utf-8',
                  )
                }
              >
                <Icon id="icon-export" variant="stroke" size="sm" />
                {t('csv.exportEvents')}
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() =>
                  download(
                    'tamwin_items_v1.csv',
                    exportItemsCsv(items),
                    'text/csv;charset=utf-8',
                  )
                }
              >
                <Icon id="icon-export" variant="stroke" size="sm" />
                {t('csv.exportItems')}
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  void createBackup(events, { deviceId }).then((backup) =>
                    download(
                      'tamwin-backup.json',
                      JSON.stringify(backup, null, 2),
                      'application/json',
                    ),
                  );
                }}
              >
                <Icon id="icon-export" variant="stroke" size="sm" />
                {t('csv.exportBackup')}
              </button>
              <button
                type="button"
                className="btn primary sm"
                onClick={() => void verifyRoundTrip()}
              >
                <Icon id="icon-check" variant="stroke" size="sm" />
                {t('csv.verifyBackup')}
              </button>
            </div>
            {status ? (
              <p role="status" style={{ marginTop: 10, fontWeight: 700 }}>
                {status}
              </p>
            ) : null}
          </div>
          <SyncPanel />
        </>
      ) : null}
    </section>
  );
}
