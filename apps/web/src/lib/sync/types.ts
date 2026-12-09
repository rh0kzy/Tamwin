// Sync envelope types (P0-2). Pure data contracts for anti-entropy exchange
// between the browser store and the optional FastAPI hub. Field names are
// camelCase here; wire.ts converts to the hub's snake_case JSON envelope.
//
// Two event kinds share the envelope (spike parity, spikes/week1-sync/run.py):
// - stock: moves quantity (mirrors the store's stock_events rows).
// - field_edit: sets one master-data field on an item; edits chain via
//   supersedesEventId. A resolution edit lists *every* fork head in
//   supersedesEventIds so the fork clears (the spike's single parent cannot
//   express that; the hub mirrors this extension).
// This folder has no runtime imports outside itself; types.ts in lib/ is
// imported type-only.

import type { EventType, StockEventRecord } from '../types.ts';

export type SyncEventKind = 'stock' | 'field_edit';

interface SyncEventBase {
  /** ULID, lexicographically sortable by creation time. */
  id: string;
  originDeviceId: string;
  updatedAt: string;
  refDoc: string;
  actor: string;
  occurredAt: string;
  recordedAt: string;
  note: string;
}

export interface SyncStockEvent extends SyncEventBase {
  kind: 'stock';
  depotId: string;
  /** Transfer destination. Null for non-transfers (and for rows coming from
   * the slice-1 store, whose schema has no destination column). */
  destDepotId?: string | null;
  itemId: string;
  type: EventType;
  qtySigned: number;
}

export interface SyncFieldEditEvent extends SyncEventBase {
  kind: 'field_edit';
  /** Entity the field belongs to (an item id, as in the spike). */
  itemId: string;
  field: string;
  /** JSON value being set (number, string, ...). Compared canonically. */
  newValue: unknown;
  /** Previous head this edit builds on, if any. */
  supersedesEventId?: string | null;
  /** Every head superseded at once — used by resolution edits. */
  supersedesEventIds?: string[];
}

export type SyncEvent = SyncStockEvent | SyncFieldEditEvent;

/** One side (branch head) of a same-field fork. */
export interface ConflictBranch {
  eventId: string;
  originDeviceId: string;
  newValue: unknown;
  updatedAt: string;
}

/** A forked (entity, field) with >1 head carrying differing values.
 * Status is always needs_review: sync never silently picks a winner. */
export interface SyncConflict {
  conflictId: string;
  entityId: string;
  field: string;
  forkParentIds: string[];
  branches: ConflictBranch[];
  status: 'needs_review';
}

export interface MergeResult {
  merged: SyncEvent[];
  conflicts: SyncConflict[];
}

/** Snake_case JSON envelope accepted by POST /sync/push (server/main.py). */
export interface WireSyncEvent {
  id: string;
  origin_device_id: string;
  updated_at: string;
  kind: SyncEventKind;
  depot_id?: string | null;
  dest_depot_id?: string | null;
  item_id: string;
  type?: EventType | null;
  qty_signed?: number | null;
  field?: string | null;
  new_value?: unknown;
  supersedes_event_id?: string | null;
  supersedes_event_ids?: string[] | null;
  ref_doc: string;
  actor: string;
  occurred_at: string;
  recorded_at: string;
  note: string;
  /** Hub-assigned arrival sequence; present on pull responses, ignored on push. */
  seq?: number;
}

/** Options every builder takes explicitly so the lib stays pure/deterministic
 * in tests (callers mint ULIDs via the store's generator). */
export interface ResolutionOptions {
  /** Fresh ULID for the resolution event. */
  id: string;
  originDeviceId: string;
  /** ISO timestamp stamped on occurredAt/recordedAt/updatedAt. Defaults to now. */
  at?: string;
}

export interface ResolutionStockOptions extends ResolutionOptions {
  /** Depot the audit row is booked against (store schema requires one). */
  depotId: string;
}

export type { EventType, StockEventRecord };
