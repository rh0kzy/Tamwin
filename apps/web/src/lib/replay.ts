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
    row.onHand += e.qtySigned;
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
    grandNet: Object.values(byType).reduce((a, b) => a + b, 0),
    eventCount: events.length,
  };
}

/** Format a signed quantity the way the mockup does: +120 / −45. */
export function formatSigned(qty: number): string {
  if (qty > 0) return `+${qty}`;
  if (qty < 0) return `−${Math.abs(qty)}`;
  return '0';
}
