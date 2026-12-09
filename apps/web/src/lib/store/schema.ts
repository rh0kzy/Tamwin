// Ledger schema (slice 1) — ported from the week-1 sync spike
// (spikes/week1-sync/run.py SCHEMA), stock-only. Sync has landed, but
// there is deliberately still no field_edit table here: pulled
// field_edits stay session-local by design. Append-only is
// enforced by triggers (spec M-2), stock_levels is derived-only.
// P0 extension: event_sync (outbox flag, kept OUT of stock_events so
// marking synced never touches the immutable row), drop_points /
// requests / request_lines per spec §5 (minimal: fixture requests carry
// no lines, so lines seed empty until the planner slice fills them).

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
    min_stock INTEGER,
    unit_weight_kg REAL,
    unit_volume_m3 REAL
);
CREATE TABLE IF NOT EXISTS stock_events (
    id TEXT PRIMARY KEY,
    origin_device_id TEXT NOT NULL REFERENCES devices(id),
    depot_id TEXT NOT NULL REFERENCES depots(id),
    dest_depot_id TEXT REFERENCES depots(id),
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
CREATE TABLE IF NOT EXISTS event_sync (
    event_id TEXT PRIMARY KEY REFERENCES stock_events(id),
    synced INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS drop_points (
    id TEXT PRIMARY KEY,
    label_fr TEXT NOT NULL,
    label_ar TEXT NOT NULL,
    lat REAL,
    lng REAL,
    window_start TEXT,
    window_end TEXT,
    origin_device_id TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS requests (
    id TEXT PRIMARY KEY,
    unit_label_fr TEXT NOT NULL,
    unit_label_ar TEXT NOT NULL,
    depot_id TEXT NOT NULL REFERENCES depots(id),
    drop_point_id TEXT NOT NULL REFERENCES drop_points(id),
    priority TEXT NOT NULL,
    needed_by_fr TEXT NOT NULL DEFAULT '',
    needed_by_ar TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    created_by TEXT NOT NULL DEFAULT '',
    origin_device_id TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS request_lines (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL REFERENCES requests(id),
    item_id TEXT NOT NULL REFERENCES items(id),
    qty INTEGER NOT NULL,
    origin_device_id TEXT,
    updated_at TEXT
);
`;
