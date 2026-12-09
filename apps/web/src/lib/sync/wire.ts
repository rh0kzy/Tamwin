// Conversions between the three event representations:
// - store rows (StockEventRecord / AppendEventInput, lib/types.ts),
// - the sync layer's camelCase SyncEvent (types.ts),
// - the hub's snake_case wire envelope (server/main.py SyncEventIn).
// Push path: store record -> SyncStockEvent -> WireSyncEvent.
// Pull path: WireSyncEvent -> SyncStockEvent -> AppendEventInput (appendEvent
// ignores an already-present id only by rejecting it — callers must diff by
// id first, see diffEvents; the store slice has no insert-or-ignore yet).

import type { AppendEventInput, StockEventRecord } from '../types.ts';
import type { SyncEvent, SyncFieldEditEvent, SyncStockEvent, WireSyncEvent } from './types.ts';

/** Store row -> sync stock event (S-6: destDepotId carried through). */
export function fromStoreRecord(record: StockEventRecord): SyncStockEvent {
  return {
    kind: 'stock',
    id: record.id,
    originDeviceId: record.originDeviceId,
    updatedAt: record.updatedAt,
    depotId: record.depotId,
    destDepotId: record.destDepotId ?? null,
    itemId: record.itemId,
    type: record.type,
    qtySigned: record.qtySigned,
    refDoc: record.refDoc,
    actor: record.actor,
    occurredAt: record.occurredAt,
    recordedAt: record.recordedAt,
    note: record.note,
  };
}

/** Sync stock event -> store append input (id preserved so replays and
 * idempotent re-pushes can key on it). */
export function toStoreAppendInput(event: SyncStockEvent): AppendEventInput {
  return {
    id: event.id,
    originDeviceId: event.originDeviceId,
    depotId: event.depotId,
    destDepotId: event.destDepotId ?? null,
    itemId: event.itemId,
    type: event.type,
    qtySigned: event.qtySigned,
    refDoc: event.refDoc,
    actor: event.actor,
    occurredAt: event.occurredAt,
    recordedAt: event.recordedAt,
    note: event.note,
  };
}

/** Sync event -> hub wire envelope (snake_case). */
export function toWireEvent(event: SyncEvent): WireSyncEvent {
  const base = {
    id: event.id,
    origin_device_id: event.originDeviceId,
    updated_at: event.updatedAt,
    ref_doc: event.refDoc,
    actor: event.actor,
    occurred_at: event.occurredAt,
    recorded_at: event.recordedAt,
    note: event.note,
  };
  if (event.kind === 'stock') {
    return {
      ...base,
      kind: 'stock',
      depot_id: event.depotId,
      dest_depot_id: event.destDepotId ?? null,
      item_id: event.itemId,
      type: event.type,
      qty_signed: event.qtySigned,
      field: null,
      new_value: null,
      supersedes_event_id: null,
      supersedes_event_ids: null,
    };
  }
  return {
    ...base,
    kind: 'field_edit',
    depot_id: null,
    dest_depot_id: null,
    item_id: event.itemId,
    type: null,
    qty_signed: null,
    field: event.field,
    new_value: event.newValue,
    supersedes_event_id: event.supersedesEventId ?? null,
    supersedes_event_ids: event.supersedesEventIds ?? null,
  };
}

const STOCK_TYPES = new Set(['receipt', 'issue', 'adjust', 'transfer', 'expire']);

/** Hub wire envelope -> sync event. Validates the kind-specific essentials
 * (the hub already validated on ingest; this guards non-hub sources). */
export function fromWireEvent(wire: WireSyncEvent): SyncEvent {
  const base = {
    id: wire.id,
    originDeviceId: wire.origin_device_id,
    updatedAt: wire.updated_at,
    refDoc: wire.ref_doc,
    actor: wire.actor,
    occurredAt: wire.occurred_at,
    recordedAt: wire.recorded_at,
    note: wire.note,
  };
  if (wire.kind === 'field_edit') {
    if (!wire.item_id || !wire.field || wire.new_value === undefined || wire.new_value === null) {
      throw new Error(`field_edit wire event ${wire.id} misses item_id/field/new_value`);
    }
    const event: SyncFieldEditEvent = {
      ...base,
      kind: 'field_edit',
      itemId: wire.item_id,
      field: wire.field,
      newValue: wire.new_value,
      supersedesEventId: wire.supersedes_event_id ?? null,
    };
    if (wire.supersedes_event_ids) event.supersedesEventIds = wire.supersedes_event_ids;
    return event;
  }
  if (wire.kind !== 'stock') {
    throw new Error(`unknown sync event kind: ${String(wire.kind)}`);
  }
  if (!wire.depot_id || !wire.item_id || !wire.type || !STOCK_TYPES.has(wire.type)) {
    throw new Error(`stock wire event ${wire.id} misses depot_id/item_id or has bad type`);
  }
  if (typeof wire.qty_signed !== 'number' || !Number.isInteger(wire.qty_signed)) {
    throw new Error(`stock wire event ${wire.id} has non-integer qty_signed`);
  }
  return {
    ...base,
    kind: 'stock',
    depotId: wire.depot_id,
    destDepotId: wire.dest_depot_id ?? null,
    itemId: wire.item_id,
    type: wire.type,
    qtySigned: wire.qty_signed,
  };
}
