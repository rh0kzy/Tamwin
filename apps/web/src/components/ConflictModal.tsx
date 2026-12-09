'use client';

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { CONFLICT } from '@/lib/fixtures';
import { useLang } from '@/lib/i18n';
import { Icon } from './Icon';

interface ConflictContextValue {
  open: boolean;
  openConflict: () => void;
  closeConflict: () => void;
}

const ConflictContext = createContext<ConflictContextValue | null>(null);

export function ConflictProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const openConflict = useCallback(() => setOpen(true), []);
  const closeConflict = useCallback(() => setOpen(false), []);
  const value = useMemo(
    () => ({ open, openConflict, closeConflict }),
    [open, openConflict, closeConflict],
  );
  return <ConflictContext.Provider value={value}>{children}</ConflictContext.Provider>;
}

export function useConflict(): ConflictContextValue {
  const ctx = useContext(ConflictContext);
  if (!ctx) throw new Error('useConflict must be used inside <ConflictProvider>');
  return ctx;
}

/**
 * Conflict card as a modal (spec D-1 / mockup screen D).
 * Picking A or B only records the resolution note in this prototype —
 * no ledger write happens in the scaffold (no store yet, see README).
 */
export function ConflictModal() {
  const { open, closeConflict } = useConflict();
  const { lang, t } = useLang();
  const [picked, setPicked] = useState<'A' | 'B' | null>(null);

  if (!open) return null;

  const side = (which: 'A' | 'B') => {
    const s = CONFLICT.sides[which];
    return (
      <div className="side">
        <h3>{s.device[lang]}</h3>
        <div className="meta">
          <span className={`statusdot ${s.state === 'synced' ? 'ok' : 'warn'}`} />
          <span>{t(`state.${s.state}`)}</span>
          <span>·</span>
          <CodeNum>{s.time}</CodeNum>
        </div>
      </div>
    );
  };

  return (
    <div
      className="backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-label={t('conf.title')}
      onClick={(e) => {
        if (e.target === e.currentTarget) closeConflict();
      }}
    >
      <div className="modal">
        <div className="modal-head">
          <h3>{t('conf.title')}</h3>
          <button type="button" className="btn icon ghost" onClick={closeConflict} aria-label={t('conf.close')} autoFocus>
            <Icon id="icon-x" variant="stroke" />
          </button>
        </div>
        <div className="modal-body">
          <p style={{ fontSize: 12, marginBottom: 10 }}>{t('conf.sub')}</p>
          <div className="conflict">
            <div className="conf-head">
              {side('A')}
              <div className="vs" style={{ fontSize: 20 }}>
                {t('common.vs')}
              </div>
              {side('B')}
            </div>
            <table className="conf">
              <thead>
                <tr>
                  <th style={thStyle}>{t('conf.champ')}</th>
                  <th style={thStyle}>{t('conf.appA')}</th>
                  <th style={thStyle}>{t('conf.appB')}</th>
                </tr>
              </thead>
              <tbody>
                {CONFLICT.rows.map((row) => (
                  <tr key={row.fieldKey} className={row.diff ? 'diff' : undefined}>
                    <td style={{ fontWeight: 700 }}>{t(row.fieldKey)}</td>
                    <td className={row.diff ? 'val' : undefined}>
                      <bdi dir="ltr">{row.a[lang]}</bdi>
                    </td>
                    <td className={row.diff ? 'val' : undefined}>
                      <bdi dir="ltr">{row.b[lang]}</bdi>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="actions">
              <button type="button" className="btn sm" onClick={() => setPicked('A')} disabled={picked !== null}>
                {t('conf.pickA')}
              </button>
              <button type="button" className="btn primary sm" onClick={() => setPicked('B')} disabled={picked !== null}>
                {t('conf.pickB')}
              </button>
            </div>
            {picked !== null ? (
              <div className="note">
                {t('conf.done')} · <span dir="ltr">{CONFLICT.reference}</span>
              </div>
            ) : null}
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={closeConflict}>
            {t('conf.close')}
          </button>
        </div>
      </div>
    </div>
  );
}

const thStyle: React.CSSProperties = {
  width: '33%',
  padding: '10px 16px',
  borderBottom: '1px solid var(--line)',
  color: 'var(--muted)',
  fontSize: 11,
  textTransform: 'uppercase',
  letterSpacing: '0.08em',
};

function CodeNum({ children }: { children: ReactNode }) {
  return (
    <bdi className="num" dir="ltr">
      {children}
    </bdi>
  );
}
