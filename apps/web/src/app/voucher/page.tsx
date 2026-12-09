'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@/components/Icon';
import { useStore } from '@/components/StoreProvider';
import { Code, DesignNotes, ScreenHead, Strip } from '@/components/ui';
import { useLang } from '@/lib/i18n';
import {
  detectQrCode,
  encodePayload,
  generateQrDataUrl,
  isBarcodeDetectorAvailable,
  parseManualEntry,
  type ParseScannedResult,
  type QrPayloadV1,
} from '@/lib/qr';
import { confirmScannedPayload, createSubmitGuard } from '@/lib/qr/confirm';

/**
 * Voucher (P0): derived from the store, not the voucher fixture. A
 * voucher is every `issue` event sharing one ref_doc (the bon it left
 * on), newest ref selected by default; code/clerk/date/destination and
 * quantities all come from those events + the items/depot tables.
 * QR is real (P0): generated from the chosen issue event (payload v1).
 * Scan-back validates the keyless checksum (typo detection only, NOT a
 * signature), shows a confirm screen, then writes one event with a
 * duplicate guard by payload event_id — atomic across tabs (T3:
 * store transaction under the ledger write lock, see
 * lib/qr/confirm.ts).
 */
export default function VoucherPage() {
  const { lang, t } = useLang();
  const { ready, error, events, items, depots, appendEvent, appendEventIfAbsent, readEvents } =
    useStore();
  const [selectedRef, setSelectedRef] = useState('');
  const [selectedEventId, setSelectedEventId] = useState('');
  const [qrData, setQrData] = useState<{
    eventId: string;
    url: string;
    text: string;
    error: string;
  } | null>(null);
  const [manualText, setManualText] = useState('');
  const [manualError, setManualError] = useState('');
  const manualRef = useRef<HTMLTextAreaElement | null>(null);
  const [scanMsg, setScanMsg] = useState('');
  const [pending, setPending] = useState<QrPayloadV1 | null>(null);
  const confirmHeadingRef = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    if (pending) confirmHeadingRef.current?.focus();
  }, [pending]);
  const [scanActor, setScanActor] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submitGuardRef = useRef(createSubmitGuard());
  const [cameraOn, setCameraOn] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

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

  const payloadEvent =
    voucherEvents.find((e) => e.id === selectedEventId) ?? voucherEvents[0];
  const payloadItem = payloadEvent ? itemById.get(payloadEvent.itemId) : undefined;

  useEffect(() => {
    let cancelled = false;
    if (!payloadEvent || !payloadItem) return;
    const eventId = payloadEvent.id;
    void (async () => {
      try {
        const text = await encodePayload({
          event_id: payloadEvent.id,
          ref_doc: payloadEvent.refDoc,
          sku: payloadItem.sku,
          qty: payloadEvent.qtySigned,
          type: payloadEvent.type,
          issued_at: payloadEvent.occurredAt,
          device_id: payloadEvent.originDeviceId,
        });
        const url = await generateQrDataUrl(text);
        if (!cancelled) setQrData({ eventId, url, text, error: '' });
      } catch {
        if (!cancelled)
          setQrData({ eventId, url: '', text: '', error: t('qr.err.generation_failed') });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [payloadEvent, payloadItem, t]);

  const qrForCurrent =
    qrData && payloadEvent && qrData.eventId === payloadEvent.id ? qrData : null;
  const qrUrl = qrForCurrent?.url ?? '';
  const payloadText = qrForCurrent?.text ?? '';
  const qrError = qrForCurrent?.error ?? '';

  const scannedIds = (): string[] => {
    try {
      const raw = window.localStorage.getItem('tamwin-qr-scanned');
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };

  const errFor = (code: string): string => {
    const key = `qr.err.${code}`;
    const localized = t(key);
    return localized === key ? t('qr.err.generic') : localized;
  };

  const handleScanResult = (result: ParseScannedResult): boolean => {
    if (!result.ok) {
      if (result.error.code !== 'no_barcode_found') setScanMsg(errFor(result.error.code));
      return false;
    }
    const payload = result.payload;
    setManualText('');
    setManualError('');
    if (payload.type === 'transfer') {
      setPending(null);
      setScanMsg(t('qr.transferUnsupported'));
      return false;
    }
    if (!items.some((i) => i.sku === payload.sku)) {
      setPending(null);
      setScanMsg(t('qr.unknownSku'));
      return false;
    }
    const duplicate =
      events.some((e) => e.id === payload.event_id) ||
      events.some((e) => e.note === `qr-scan:${payload.event_id}`) ||
      scannedIds().includes(payload.event_id);
    if (duplicate) {
      setPending(null);
      setScanMsg(t('qr.alreadyScanned'));
      return false;
    }
    setPending(payload);
    setScanMsg('');
    return true;
  };

  const stopCamera = (): void => {
    if (scanTimerRef.current) clearInterval(scanTimerRef.current);
    scanTimerRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraOn(false);
  };

  useEffect(() => stopCamera, []);

  const startCamera = async (): Promise<void> => {
    if (!isBarcodeDetectorAvailable()) {
      setScanMsg(errFor('detector_unavailable'));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      setCameraOn(true);
      scanTimerRef.current = setInterval(() => {
        const video = videoRef.current;
        if (!video) return;
        void detectQrCode(video).then((result) => {
          if (result.ok) {
            stopCamera();
            handleScanResult(result);
          }
        });
      }, 600);
    } catch {
      setScanMsg(errFor('detector_error'));
    }
  };

  const confirmScan = async (): Promise<void> => {
    if (!pending || !depots[0] || submitting) return;
    const payload = pending;
    setSubmitting(true);
    try {
      const result = await confirmScannedPayload(payload, {
        appendEvent,
        // T3 cross-tab atomic confirm-append (store transaction +
        // ledger write lock): two tabs confirming the same payload
        // write exactly one event; the loser gets `duplicate`.
        appendIfAbsent: (input, absent) => appendEventIfAbsent(input, absent),
        listEvents: readEvents,
        resolveItemId: (sku) => items.find((i) => i.sku === sku)?.id ?? null,
        depotId: depots[0].id,
        actor: scanActor,
        scannedIds,
        recordScanned: (eventId) => {
          try {
            window.localStorage.setItem(
              'tamwin-qr-scanned',
              JSON.stringify([...scannedIds(), eventId]),
            );
          } catch {
            // device-local guard is best-effort; store note guard still applies
          }
        },
        guard: submitGuardRef.current,
      });
      if (result.status === 'written') {
        setPending(null);
        setScanMsg(t('vou.scanDone'));
      } else if (result.status === 'duplicate') {
        setPending(null);
        setScanMsg(t('qr.alreadyScanned'));
      } else if (result.status === 'unknown-sku') {
        setPending(null);
        setScanMsg(t('qr.unknownSku'));
      } else if (result.status === 'transfer-unsupported') {
        setPending(null);
        setScanMsg(t('qr.transferUnsupported'));
      }
      // 'busy': a first confirm is already in flight and will update the
      // UI when it lands — deliberate no-op here.
    } catch {
      setScanMsg(t('qr.err.generic'));
    } finally {
      setSubmitting(false);
    }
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
              {voucherEvents.length > 1 ? (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontWeight: 700, fontSize: 13, marginBottom: 10 }}>
                  {t('vou.qrEvent')}
                  <select
                    style={{ minHeight: 44, padding: '9px 10px', border: '1px solid var(--line)', borderRadius: 8, background: 'var(--surface)', color: 'var(--ink)', font: 'inherit', fontSize: 14 }}
                    value={payloadEvent?.id ?? ''}
                    onChange={(e) => setSelectedEventId(e.target.value)}
                  >
                    {voucherEvents.map((e) => {
                      const it = itemById.get(e.itemId);
                      return (
                        <option key={e.id} value={e.id}>
                          <bdi dir="ltr">{it?.sku ?? e.itemId} · {e.qtySigned}</bdi>
                        </option>
                      );
                    })}
                  </select>
                </label>
              ) : null}
              <div className="qrblock">
                {qrUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={qrUrl} alt={t('vou.qr')} width={120} height={120} />
                ) : (
                  <span>{qrError || t('vou.qr')}</span>
                )}
                <span>{t('vou.qr')}</span>
              </div>
              {payloadText ? (
                <p className="qrpayload">
                  {t('vou.qrPayload')}:{' '}
                  <code dir="ltr">{payloadText}</code>
                </p>
              ) : null}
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
      </div>

      <div className="section no-print" style={{ marginTop: 14 }}>
        <div className="sec-head">
          <h2>{t('qr.scanTitle')}</h2>
        </div>
        <p style={{ fontSize: 13 }}>{t('qr.scanHint')}</p>
        <p style={{ fontSize: 12, color: 'var(--muted)' }}>{t('qr.checksumHonest')}</p>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontWeight: 700, fontSize: 13, maxWidth: 520 }}>
          {t('qr.manualLabel')}
          <textarea
            ref={manualRef}
            id="qr-manual"
            value={manualText}
            onChange={(e) => {
              setManualText(e.target.value);
              if (manualError) setManualError('');
            }}
            rows={3}
            dir="ltr"
            aria-invalid={manualError ? true : undefined}
            aria-describedby={manualError ? 'qr-manual-error' : undefined}
            style={{ minHeight: 64, padding: '9px 10px', border: '1px solid var(--line)', borderRadius: 8, background: 'var(--surface)', color: 'var(--ink)', font: 'inherit', fontSize: 12 }}
          />
        </label>
        {manualError ? (
          <p id="qr-manual-error" className="field-error" role="alert">
            {manualError}
          </p>
        ) : null}
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontWeight: 700, fontSize: 13, maxWidth: 320, marginTop: 10 }}>
          {t('qr.actor')}
          <input
            value={scanActor}
            onChange={(e) => setScanActor(e.target.value)}
            style={{ minHeight: 44, padding: '9px 10px', border: '1px solid var(--line)', borderRadius: 8, background: 'var(--surface)', color: 'var(--ink)', font: 'inherit', fontSize: 14 }}
          />
        </label>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              void parseManualEntry(manualText).then((result) => {
                if (!result.ok) {
                  setManualError(errFor(result.error.code));
                  setScanMsg('');
                  manualRef.current?.focus();
                  return;
                }
                setManualError('');
                handleScanResult(result);
              });
            }}
          >
            <Icon id="icon-scan" variant="stroke" size="sm" />
            {t('qr.manualBtn')}
          </button>
          {cameraOn ? (
            <button type="button" className="btn ghost" onClick={stopCamera}>
              {t('qr.cameraStop')}
            </button>
          ) : (
            <button type="button" className="btn ghost" onClick={() => void startCamera()}>
              <Icon id="icon-scan" variant="stroke" size="sm" />
              {t('vou.btnScan')}
            </button>
          )}
        </div>
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          style={{ display: cameraOn ? 'block' : 'none', maxWidth: 320, marginTop: 12 }}
        />
        {scanMsg ? (
          <p style={{ fontSize: 13, fontWeight: 800, marginTop: 10 }} role="alert">
            {scanMsg}
          </p>
        ) : null}
        {pending ? (
          <div role="group" aria-labelledby="qr-confirm-title" style={{ marginTop: 14, border: '1px solid var(--line)', borderRadius: 8, padding: 12 }}>
            <h3 id="qr-confirm-title" tabIndex={-1} ref={confirmHeadingRef} style={{ fontWeight: 800, marginTop: 0 }}>
              {t('qr.confirmTitle')}
            </h3>
            <p style={{ fontSize: 13 }}>
              <Code>{pending.sku}</Code> · <bdi dir="ltr">{pending.qty}</bdi> ·{' '}
              {t(`type.${pending.type}`)} · <Code>{pending.ref_doc}</Code>
            </p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" className="btn primary" disabled={submitting} onClick={() => void confirmScan()}>
                <Icon id="icon-check" variant="stroke" size="sm" />
                {t('qr.confirmBtn')}
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={submitting}
                onClick={() => {
                  setPending(null);
                  setScanMsg('');
                }}
              >
                {t('qr.cancelBtn')}
              </button>
            </div>
          </div>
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
