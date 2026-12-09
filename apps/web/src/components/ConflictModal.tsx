'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { CONFLICT } from '@/lib/fixtures';
import { useLang } from '@/lib/i18n';
import { buildConflictResolution } from '@/lib/store/validate';
import { Icon } from './Icon';
import { useStore } from './StoreProvider';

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
 * Picking A or B appends the resolution to the ledger (P0): an
 * `adjust` marker event with qtySigned 0, ref = conflict reference,
 * note naming the kept side — see buildConflictResolution in
 * lib/store/validate.ts for why no stock delta is invented. The card
 * itself (sides/rows) is still the labelled sample fixture until the
 * hub slice produces real conflicts from sync partition data.
 */
export function ConflictModal() {
  const { open, closeConflict } = useConflict();
  const { lang, t } = useLang();
  const { ready, items, depots, appendEvent } = useStore();
  const [picked, setPicked] = useState<'A' | 'B' | null>(null);
  const [confirming, setConfirming] = useState<'A' | 'B' | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  // Focus trap + Escape + return focus (WCAG 2.4.3 / gov pattern):
  // capture the invoking element when the dialog opens, move focus
  // inside, keep Tab cycling within the dialog, restore on close.
  const closeModal = useCallback((): void => {
    setConfirming(null);
    closeConflict();
  }, [closeConflict]);

  useEffect(() => {
    if (!open) return;
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const first = dialogRef.current?.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    first?.focus();
    return () => {
      returnFocusRef.current?.focus?.();
    };
  }, [open]);

  const onDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
      return;
    }
    if (e.key !== 'Tab') return;
    const root = dialogRef.current;
    if (!root) return;
    const focusable = Array.from(
      root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (focusable.length === 0) return;
    const firstEl = focusable[0];
    const lastEl = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === firstEl) {
      e.preventDefault();
      lastEl.focus();
    } else if (!e.shiftKey && document.activeElement === lastEl) {
      e.preventDefault();
      firstEl.focus();
    }
  };

  if (!open) return null;

  const resolve = async (choice: 'A' | 'B'): Promise<void> => {
    if (picked !== null || submitting) return;
    const depot = depots[0];
    const conflictItemName = CONFLICT.rows.find((r) => r.fieldKey === 'conf.item')?.a.fr;
    const item =
      items.find((i) => i.nameFr === conflictItemName) ?? items[0];
    if (!ready || !depot || !item) {
      setSaveError(true);
      return;
    }
    setSubmitting(true);
    setSaveError(false);
    try {
      await appendEvent(
        buildConflictResolution({
          picked: choice,
          reference: CONFLICT.reference,
          depotId: depot.id,
          itemId: item.id,
          actor: CONFLICT.sides[choice].device.fr,
        }),
      );
      setPicked(choice);
    } catch {
      setSaveError(true);
    } finally {
      setSubmitting(false);
    }
  };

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
        if (e.target === e.currentTarget) closeModal();
      }}
      onKeyDown={onDialogKeyDown}
    >
      <div className="modal" ref={dialogRef}>
        <div className="modal-head">
          <h3>{t('conf.title')}</h3>
          <button type="button" className="btn icon ghost" onClick={closeModal} aria-label={t('conf.close')}>
            <Icon id="icon-x" variant="stroke" />
          </button>
        </div>
        <div className="modal-body">
          <p style={{ fontSize: 12, marginBottom: 10 }}>{t('conf.sub')}</p>
          <div className="strip warn" role="note" style={{ marginBottom: 12 }}>
            <span>{t('conf.warning')}</span>
          </div>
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
              <button
                type="button"
                className="btn sm"
                onClick={() => setConfirming('A')}
                disabled={picked !== null || submitting}
              >
                {t('conf.pickA')}
              </button>
              <button
                type="button"
                className="btn primary sm"
                onClick={() => setConfirming('B')}
                disabled={picked !== null || submitting}
              >
                {t('conf.pickB')}
              </button>
            </div>
            {confirming !== null && picked === null ? (
              <div className="actions" role="group" aria-label={t('conf.confirmChoice')}>
                <span style={{ fontWeight: 700, fontSize: 13, marginInlineEnd: 'auto' }}>
                  {confirming === 'A' ? t('conf.pickA') : t('conf.pickB')}
                </span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setConfirming(null)}
                  disabled={submitting}
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => void resolve(confirming)}
                  disabled={submitting}
                >
                  {t('conf.confirmChoice')}
                </button>
              </div>
            ) : null}
            {submitting ? (
              <div className="note" role="status">
                {t('conf.saving')}
              </div>
            ) : null}
            {saveError ? (
              <div className="note" role="alert">
                {t('conf.error')}
              </div>
            ) : null}
            {picked !== null ? (
              <div className="note">
                {t('conf.done')} · <span dir="ltr">{CONFLICT.reference}</span>
              </div>
            ) : null}
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={closeModal}>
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
