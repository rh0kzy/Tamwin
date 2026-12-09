export type Lang = 'fr' | 'ar';

export interface Localized {
  fr: string;
  ar: string;
}

export type EventType = 'receipt' | 'issue' | 'transfer' | 'adjust';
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
  usedKg: number;
  stops: string[];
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
}

export interface Corridor {
  note: string;
  stops: CorridorStop[];
  polyline: string;
}
