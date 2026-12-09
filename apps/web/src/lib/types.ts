export type Lang = 'fr' | 'ar';

export interface Localized {
  fr: string;
  ar: string;
}

export type EventType = 'receipt' | 'issue' | 'transfer' | 'adjust' | 'expire';
export type SyncState = 'synced' | 'queued' | 'local' | 'failed';

export interface StockEvent {
  id: string;
  time: string;
  type: EventType;
  item: string;
  qtySigned: number;
  actor: string;
  ref: string;
  state: SyncState;
  /** Transfer destination depot name (fixture seed only; S-6). */
  dest?: string;
}

export type Priority = 'urgent' | 'high' | 'normal';
export type RequestState = 'planned' | 'waiting';

export interface ResupplyRequest {
  id: string;
  unit: Localized;
  drop: Localized;
  priority: Priority;
  neededBy: Localized;
  state: RequestState;
  truck: string;
}

export interface Truck {
  id: string;
  capacityKg: number;
  /** Optional planner fields; absent in the demo fixture (live derivation refuses honestly). */
  capacityM3?: number;
  rangeKm?: number;
  usedKg: number;
  stops: string[];
  stopsAr?: string[];
  eta: string;
  why: Localized;
}

export interface VoucherItem {
  sku: string;
  designation: Localized;
  unit: Localized;
  qty: number;
}

export interface Voucher {
  code: string;
  clerk: string;
  date: Localized;
  drop: Localized;
  items: VoucherItem[];
}

export type QueueState = 'bad' | 'warn' | 'ok';

export interface QueueItem {
  item: string;
  typeKey: string;
  owner: string;
  action: Localized;
  state: QueueState;
  opensConflict?: boolean;
}

export interface DashboardFixture {
  kpi: { stock: number; low: number; open: number; fleet: number };
  queue: QueueItem[];
}

export interface ConflictSide {
  device: Localized;
  time: string;
  state: SyncState;
}

export interface ConflictRow {
  fieldKey: string;
  a: Localized;
  b: Localized;
  diff: boolean;
}

export interface ConflictFixture {
  reference: string;
  sides: { A: ConflictSide; B: ConflictSide };
  rows: ConflictRow[];
}

export interface CorridorStop {
  n: number;
  x: number;
  y: number;
  r: number;
  label: string;
  labelAr: string;
  code: string;
}

export interface Corridor {
  note: string;
  stops: CorridorStop[];
  polyline: string;
}

// --- Browser store records (slice 1, spec §5 subset) ---

export interface StockEventRecord {
  id: string;
  originDeviceId: string;
  depotId: string;
  /** Transfer destination (S-6); null/absent for non-transfers. */
  destDepotId?: string | null;
  itemId: string;
  type: EventType;
  qtySigned: number;
  refDoc: string;
  actor: string;
  occurredAt: string;
  recordedAt: string;
  note: string;
  updatedAt: string;
  /**
   * Outbox flag (P0): false = local-only, waiting for the hub slice to
   * mark it synced. Lives in the separate event_sync table so marking an
   * event synced never rewrites the immutable stock_events row (M-2).
   * Optional because the sync/csv libs construct StockEventRecord
   * literals without it (undefined = unsynced); LedgerStore always sets it.
   */
  synced?: boolean;
}

export interface ItemRecord {
  id: string;
  sku: string;
  nameFr: string;
  nameAr: string;
  unit: string;
  category?: string;
  shelfLifeDays?: number | null;
  /** Sample threshold seeded per item; null/absent = no threshold (UI falls back to on-hand <= 0). */
  minStock?: number | null;
  /** Planner-required per-unit weight (contracts §1.1 EXTENSION); null = unknown, never invented. */
  unitWeightKg?: number | null;
  /** Planner-required per-unit volume (contracts §1.1 EXTENSION); null = unknown, never invented. */
  unitVolumeM3?: number | null;
}

export type RequestPriority = 'urgent' | 'high' | 'normal';
export type RequestStatus = 'planned' | 'waiting' | string;

export interface DropPointRecord {
  id: string;
  labelFr: string;
  labelAr: string;
  lat?: number | null;
  lng?: number | null;
  windowStart?: string | null;
  windowEnd?: string | null;
}

export interface RequestRecord {
  id: string;
  unitFr: string;
  unitAr: string;
  depotId: string;
  dropPointId: string;
  priority: RequestPriority;
  neededByFr: string;
  neededByAr: string;
  status: RequestStatus;
  createdBy: string;
  originDeviceId: string;
  updatedAt: string;
}

export interface RequestLineRecord {
  id: string;
  requestId: string;
  itemId: string;
  qty: number;
  originDeviceId: string;
  updatedAt: string;
}

export interface DepotRecord {
  id: string;
  nameFr: string;
  nameAr: string;
  wilayaCode: string;
}

export interface AppendEventInput {
  id?: string;
  originDeviceId?: string;
  depotId: string;
  /** Required iff type==='transfer', must differ from depotId (S-6). */
  destDepotId?: string | null;
  itemId: string;
  type: EventType;
  qtySigned: number;
  refDoc: string;
  actor: string;
  occurredAt?: string;
  recordedAt?: string;
  note?: string;
}

export interface StoreReplayResult {
  /** Display figure per type: sum of qty_signed (transfer stays negative). */
  byType: Record<EventType, number>;
  /** Global per-item balance: source effects + destination credits (S-6). */
  byItem: { itemId: string; itemName: string; onHand: number; eventCount: number }[];
  /** Per-depot/item cells: transfers credit the destination cell (S-6). */
  byDepotItem: {
    depotId: string;
    itemId: string;
    itemName: string;
    onHand: number;
    eventCount: number;
  }[];
  /** Sum of all cell on_hands (was sum of byType before S-6: +100 on fixtures). */
  grandNet: number;
  eventCount: number;
}
