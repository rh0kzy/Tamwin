// Ledger schema (slice 1) — ported from the week-1 sync spike
// (spikes/week1-sync/run.py SCHEMA), stock-only: the spike's field_edit /
// conflicts tables belong to the future sync slice. Append-only is
// enforced by triggers (spec M-2), stock_levels is derived-only.

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    name TEXT,
    last_sync_at TEXT
);
CREATE TABLE IF NOT EXISTS depots (
    id TEXT PRIMARY KEY,
    name_fr TEXT NOT NULL,
    name_ar TEXT NOT NULL,
    wilaya_code TEXT NOT NULL,
    lat REAL,
    lng REAL
);
CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    sku TEXT NOT NULL UNIQUE,
    name_fr TEXT NOT NULL,
    name_ar TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT '',
    category TEXT,
    shelf_life_days INTEGER,
    min_stock INTEGER
);
CREATE TABLE IF NOT EXISTS stock_events (
    id TEXT PRIMARY KEY,
    origin_device_id TEXT NOT NULL REFERENCES devices(id),
    depot_id TEXT NOT NULL REFERENCES depots(id),
    item_id TEXT NOT NULL REFERENCES items(id),
    type TEXT NOT NULL CHECK (type IN ('receipt', 'issue', 'adjust', 'transfer', 'expire')),
    qty_signed INTEGER NOT NULL,
    ref_doc TEXT NOT NULL DEFAULT '',
    actor TEXT NOT NULL DEFAULT '',
    occurred_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stock_events_order ON stock_events (occurred_at, id);
CREATE TRIGGER IF NOT EXISTS stock_events_no_update BEFORE UPDATE ON stock_events
BEGIN SELECT RAISE(ABORT, 'append-only ledger: UPDATE forbidden'); END;
CREATE TRIGGER IF NOT EXISTS stock_events_no_delete BEFORE DELETE ON stock_events
BEGIN SELECT RAISE(ABORT, 'append-only ledger: DELETE forbidden'); END;
CREATE TABLE IF NOT EXISTS stock_levels (
    depot_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    on_hand INTEGER NOT NULL,
    as_of_event_id TEXT,
    PRIMARY KEY (depot_id, item_id)
);
`;
