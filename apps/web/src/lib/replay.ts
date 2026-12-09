import type { EventType, StockEvent } from './types.ts';

/**
 * Ledger replay (spec M-2): on-hand is derived by replaying immutable
 * events. There is deliberately no edit/delete/mutate path here — this
 * module is read-only pure computation over the fixture events.
 */

export const EVENT_TYPES: EventType[] = ['receipt', 'issue', 'transfer', 'adjust'];

export interface ReplayByItem {
  item: string;
  onHand: number;
  eventCount: number;
}

export interface ReplayResult {
  byType: Record<EventType, number>;
  byItem: ReplayByItem[];
  grandNet: number;
  eventCount: number;
}

export function replayByType(events: StockEvent[]): Record<EventType, number> {
  const totals: Record<EventType, number> = {
    receipt: 0,
    issue: 0,
    transfer: 0,
    adjust: 0,
    expire: 0,
  };
  for (const e of events) totals[e.type] += e.qtySigned;
  return totals;
}

export function replayByItem(events: StockEvent[]): ReplayByItem[] {
  const seen = new Map<string, ReplayByItem>();
  for (const e of events) {
    const row = seen.get(e.item) ?? { item: e.item, onHand: 0, eventCount: 0 };
    // S-6: a transfer debits the source and credits the destination, so
    // globally per item it nets 0 (destination-aware fixture replay).
    row.onHand += e.type === 'transfer' && e.dest ? 0 : e.qtySigned;
    row.eventCount += 1;
    seen.set(e.item, row);
  }
  return [...seen.values()];
}

export function replay(events: StockEvent[]): ReplayResult {
  const byType = replayByType(events);
  const byItem = replayByItem(events);
  return {
    byType,
    byItem,
    // Sum of cells (= sum of per-item balances), not sum of byType (S-6).
    grandNet: byItem.reduce((a, r) => a + r.onHand, 0),
    eventCount: events.length,
  };
}

/**
 * Format an ISO timestamp as local HH:MM for the ledger table.
 * Appended rows carry UTC (`Z`) stamps while seeded rows carry
 * `+01:00` — formatting the instant (not slicing the string) makes
 * both display the same wall-clock time on the clerk's device.
 */
export function formatLedgerTime(iso: string, lang: 'fr' | 'ar' = 'fr'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(11, 16);
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-DZ' : 'fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

/** Format a signed quantity the way the mockup does: +120 / −45. */
export function formatSigned(qty: number, lang: 'fr' | 'ar' = 'fr'): string {
  if (lang === 'ar') {
    return new Intl.NumberFormat('ar-DZ', { signDisplay: 'always' }).format(qty);
  }
  if (qty > 0) return `+${qty}`;
  if (qty < 0) return `−${Math.abs(qty)}`;
  return '0';
}
