import type { ReactNode } from 'react';
import type { SyncState } from '@/lib/types';
import { Icon } from './Icon';

const STATE_CHIP: Record<SyncState, string> = {
  synced: 'ok',
  queued: 'warn',
  local: 'neutral',
  failed: 'bad',
};

/** Sync state is never colour alone: chip + translated label (mockup rule). */
export function SyncChip({ state, label }: { state: SyncState; label: string }) {
  return <span className={`chip ${STATE_CHIP[state]}`}>{label}</span>;
}

/** Codes, SKUs, names and clocks are never mirrored: always LTR + isolated. */
export function Code({ children }: { children: ReactNode }) {
  return (
    <bdi className="code" dir="ltr">
      {children}
    </bdi>
  );
}

export function ScreenHead({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="scr-head">
      <h1>{title}</h1>
      <p>{sub}</p>
    </div>
  );
}

export function Strip({ children, tone }: { children: ReactNode; tone?: 'warn' | 'bad' }) {
  return (
    <div className={`strip${tone ? ` ${tone}` : ''}`}>
      <Icon id="icon-package" variant="stroke" size="sm" />
      <span>{children}</span>
    </div>
  );
}

/**
 * Design notes: `items` are already translated by the page via t()
 * (messages.json `notes.*` keys) — no user-visible string lives here.
 */
export function DesignNotes({ items }: { items: { lead: string; body: string }[] }) {
  return (
    <div className="designnotes">
      <ul>
        {items.map((item) => (
          <li key={item.lead}>
            <b>{item.lead}</b> {item.body}
          </li>
        ))}
      </ul>
    </div>
  );
}
