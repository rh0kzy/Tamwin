'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@/components/StoreProvider';
import { Code, DesignNotes, ScreenHead, Strip } from '@/components/ui';
import { useLang } from '@/lib/i18n';

/**
 * Voucher (P0): derived from the store, not the voucher fixture. A
 * voucher is every `issue` event sharing one ref_doc (the bon it left
 * on), newest ref selected by default; code/clerk/date/destination and
 * quantities all come from those events + the items/depot tables.
 * QR stays the labelled demo placeholder (real QR is the QR slice).
 */
export default function VoucherPage() {
  const { lang, t } = useLang();
  const { ready, error, events, items, depots } = useStore();
  const [selectedRef, setSelectedRef] = useState('');
  const [scanMsg, setScanMsg] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const issueEvents = useMemo(
    () => events.filter((e) => e.type === 'issue'),
    [events],
  );
  const refs = useMemo(
    () => [...new Set(issueEvents.map((e) => e.refDoc))],
    [issueEvents],
  );
  const effectiveRef =
    selectedRef && refs.includes(selectedRef)
      ? selectedRef
      : (refs[refs.length - 1] ?? '');

  const voucherEvents = useMemo(
    () => issueEvents.filter((e) => e.refDoc === effectiveRef),
    [issueEvents, effectiveRef],
  );
  const itemById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  );
  const depot = depots[0];
  const depotName = depot ? (lang === 'ar' ? depot.nameAr : depot.nameFr) : '';

  const first = voucherEvents[0];
  const destination =
    voucherEvents.find((e) => e.note && e.note !== 'fixture-sample')?.note ||
    depotName;
  const dateLabel = first
    ? new Intl.DateTimeFormat(lang === 'ar' ? 'ar-DZ' : 'fr-FR', {
        dateStyle: 'medium',
      }).format(new Date(first.occurredAt))
    : '';

  const lines = voucherEvents.map((e) => {
    const item = itemById.get(e.itemId);
    return {
      key: e.id,
      sku: item?.sku ?? e.itemId,
      designation: item ? (lang === 'ar' ? item.nameAr : item.nameFr) : e.itemId,
      unit: item?.unit ? item.unit : '—',
      qty: Math.abs(e.qtySigned),
    };
  });
  const total = lines.reduce((a, i) => a + i.qty, 0);

  const scanSim = () => {
    setScanMsg(`${t('vou.btnScan')}…`);
    timer.current = setTimeout(() => setScanMsg(t('vou.scanDone')), 900);
  };

  return (
    <section className="screen" id="screen-voucher">
      <ScreenHead title={t('vou.title')} sub={t('vou.sub')} />
      <Strip>{t('vou.strip')}</Strip>

      {error ? (
        <div className="section" role="alert">
          <p>{t('store.error')}</p>
          <p>
            <Code>{error}</Code>
          </p>
        </div>
      ) : null}
      {!ready && !error ? <p role="status">{t('store.loading')}</p> : null}

      {ready && !error && refs.length === 0 ? (
        <p role="status">{t('vou.empty')}</p>
      ) : null}

      {ready && !error && effectiveRef ? (
        <>
          <div className="section no-print">
            <label
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontWeight: 700,
                fontSize: 13,
                maxWidth: 320,
              }}
            >
              {t('vou.selectRef')}
              <select
                style={{
                  minHeight: 44,
                  padding: '9px 10px',
                  border: '1px solid var(--line)',
                  borderRadius: 8,
                  background: 'var(--surface)',
                  color: 'var(--ink)',
                  font: 'inherit',
                  fontSize: 14,
                }}
                value={effectiveRef}
                onChange={(e) => setSelectedRef(e.target.value)}
              >
                {refs.map((ref) => (
                  <option key={ref} value={ref}>
                    <bdi dir="ltr">{ref}</bdi>
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="voucher">
            <div className="vhead">
              <div className="vtitle">
                <h2>{t('vou.bon')}</h2>
                <p>
                  {t('vou.from')} <bdi dir="ltr">{depotName}</bdi>
                </p>
              </div>
              <div className="vcode">
                <bdi className="num" dir="ltr">{effectiveRef}</bdi>
              </div>
            </div>
            <div className="vbody">
              <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', marginBottom: 14 }}>
                <div style={{ minWidth: 170 }}>
                  <p style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.1em', color: '#5B6770', margin: '0 0 4px' }}>
                    {t('vou.date')}
                  </p>
                  <p style={{ fontWeight: 800, margin: 0 }}>{dateLabel}</p>
                </div>
                <div style={{ minWidth: 170 }}>
                  <p style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.1em', color: '#5B6770', margin: '0 0 4px' }}>
                    {t('vou.clerk')}
                  </p>
                  <p style={{ fontWeight: 800, margin: 0 }}>
                    <Code>{first?.actor ?? '—'}</Code>
                  </p>
                </div>
                <div style={{ minWidth: 170 }}>
                  <p style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.1em', color: '#5B6770', margin: '0 0 4px' }}>
                    {t('vou.drop')}
                  </p>
                  <p style={{ fontWeight: 800, margin: 0 }}>{destination}</p>
                </div>
              </div>
              <table>
                <thead>
                  <tr>
                    <th>{t('col.sku')}</th>
                    <th>{t('col.designation')}</th>
                    <th>{t('col.unit')}</th>
                    <th>{t('col.qty')}</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((i) => (
                    <tr key={i.key}>
                      <td>
                        <Code>{i.sku}</Code>
                      </td>
                      <td>{i.designation}</td>
                      <td>{i.unit}</td>
                      <td className="num" dir="ltr">{i.qty}</td>
                    </tr>
                  ))}
                  <tr className="totals">
                    <td colSpan={3}>{t('vou.total')}</td>
                    <td className="num" dir="ltr">{total}</td>
                  </tr>
                </tbody>
              </table>
              <div className="qrblock">
                <svg width="70" height="70" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h6v6h-6zM9 9h6v6H9z" fill="#167A4A" />
                </svg>
                <span>{t('vou.qr')}</span>
              </div>
            </div>
            <div className="vfoot">
              <span>{t('vou.note')}</span>
              <span className="chip ok" style={{ fontSize: 11 }}>
                {t('vou.lang')}
              </span>
            </div>
          </div>
        </>
      ) : null}

      <div className="section no-print" style={{ marginTop: 14 }}>
        <div className="sec-head">
          <h2>{t('vou.print')}</h2>
        </div>
        <button type="button" className="btn" onClick={() => window.print()}>
          {t('vou.btnPrint')}
        </button>{' '}
        <button type="button" className="btn ghost" onClick={scanSim}>
          {t('vou.btnScan')}
        </button>
        {scanMsg ? (
          <span style={{ fontSize: 13, color: 'var(--green-dark)', fontWeight: 800, marginInlineStart: 10 }} role="status">
            {scanMsg}
          </span>
        ) : null}
      </div>

      <DesignNotes
        items={[
          { lead: t('notes.voucher.1.lead'), body: t('notes.voucher.1.body') },
          { lead: t('notes.voucher.2.lead'), body: t('notes.voucher.2.body') },
          { lead: t('notes.voucher.3.lead'), body: t('notes.voucher.3.body') },
        ]}
      />
    </section>
  );
}
