'use client';

import { useEffect, useRef, useState } from 'react';
import { Code, DesignNotes, ScreenHead, Strip } from '@/components/ui';
import { VOUCHER } from '@/lib/fixtures';
import { useLang } from '@/lib/i18n';

export default function VoucherPage() {
  const { lang, t } = useLang();
  const [scanMsg, setScanMsg] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const total = VOUCHER.items.reduce((a, i) => a + i.qty, 0);

  const scanSim = () => {
    setScanMsg(`${t('vou.btnScan')}…`);
    timer.current = setTimeout(() => setScanMsg(t('vou.scanDone')), 900);
  };

  return (
    <section className="screen" id="screen-voucher">
      <ScreenHead title={t('vou.title')} sub={t('vou.sub')} />
      <Strip>{t('vou.strip')}</Strip>

      <div className="voucher">
        <div className="vhead">
          <div className="vtitle">
            <h2>{t('vou.bon')}</h2>
            <p>{t('vou.depot')}</p>
          </div>
          <div className="vcode">
            <bdi className="num" dir="ltr">{VOUCHER.code}</bdi>
          </div>
        </div>
        <div className="vbody">
          <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', marginBottom: 14 }}>
            <div style={{ minWidth: 170 }}>
              <p style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.1em', color: '#5B6770', margin: '0 0 4px' }}>
                {t('vou.date')}
              </p>
              <p style={{ fontWeight: 800, margin: 0 }}>{VOUCHER.date[lang]}</p>
            </div>
            <div style={{ minWidth: 170 }}>
              <p style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.1em', color: '#5B6770', margin: '0 0 4px' }}>
                {t('vou.clerk')}
              </p>
              <p style={{ fontWeight: 800, margin: 0 }}>
                <Code>{VOUCHER.clerk}</Code>
              </p>
            </div>
            <div style={{ minWidth: 170 }}>
              <p style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.1em', color: '#5B6770', margin: '0 0 4px' }}>
                {t('vou.drop')}
              </p>
              <p style={{ fontWeight: 800, margin: 0 }}>{VOUCHER.drop[lang]}</p>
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
              {VOUCHER.items.map((i) => (
                <tr key={i.sku}>
                  <td>
                    <Code>{i.sku}</Code>
                  </td>
                  <td>{i.designation[lang]}</td>
                  <td>{i.unit[lang]}</td>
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

      <DesignNotes>
        <li>
          <b>Impression propre.</b> Feuille @media print : seule la zone du bon sort sur papier ; chrome et navigation
          masqués.
        </li>
        <li>
          <b>QR clairement identifié comme démo.</b> Aucun faussairement : la zone QR est étiquetée « emplacement à
          valider ».
        </li>
        <li>
          <b>Bilingue AR/FR.</b> Le même bon rend identiquement en arabe et en français (bascule en un clic en haut de
          page).
        </li>
      </DesignNotes>
    </section>
  );
}
