import type {
  AppendEventInput,
  DepotRecord,
  DropPointRecord,
  EventType,
  ItemRecord,
  RequestLineRecord,
  RequestRecord,
  StockEventRecord,
  StoreReplayResult,
} from '../types.ts';
import { SCHEMA_SQL } from './schema.ts';
import { createUlidGenerator } from './ulid.ts';

/**
 * Result of the atomic confirm-append: either the event was written,
 * or a matching event already existed and nothing was written.
 */
export type AppendIfAbsentResult =
  | { status: 'written'; record: StockEventRecord }
  | { status: 'duplicate' };

export interface LedgerStore {
  init(): Promise<void>;
  ensureDevice(id: string, name?: string): Promise<void>;
  upsertDepot(depot: DepotRecord): Promise<DepotRecord>;
  upsertItem(item: ItemRecord): Promise<ItemRecord>;
  /**
   * Transactional batch upsert (CSV items import): every item is
   * written inside ONE sql.js transaction and persisted once; any
   * failure (SQL error mid-batch or persist failure) rolls back /
   * restores so ZERO items of that batch are persisted — never a
   * partial import.
   */
  upsertItemsBatch(items: ItemRecord[]): Promise<ItemRecord[]>;
  appendEvent(input: AppendEventInput): Promise<StockEventRecord>;
  /**
   * Atomic check-then-append (QR scan-back confirm): inside ONE
   * transaction, returns `duplicate` without writing when an event
   * with `absent.eventId` (stock_events.id) or `absent.refNote`
   * (stock_events.note, e.g. `qr-scan:<event_id>`) already exists;
   * otherwise appends and returns `written`. Cross-tab safety comes
   * from the caller reloading latest persisted bytes under the
   * `tamwin-ledger-write` Web Lock (see lib/store/persist.ts
   * `appendIfAbsentWithLatestBytes`), so check+append+persist are
   * serialized across tabs: two tabs confirming the same payload
   * write exactly one event.
   */
  appendEventIfAbsent(
    input: AppendEventInput,
    absent: { eventId?: string; refNote?: string },
  ): Promise<AppendIfAbsentResult>;
  appendEventsBatch(inputs: AppendEventInput[]): Promise<StockEventRecord[]>;
  /** Hub-slice hook: flag events synced in the outbox table (never rewrites stock_events). */
  markEventsSynced(ids: string[]): Promise<void>;
  listEvents(): Promise<StockEventRecord[]>;
  listItems(): Promise<ItemRecord[]>;
  listDepots(): Promise<DepotRecord[]>;
  upsertDropPoint(drop: DropPointRecord): Promise<DropPointRecord>;
  listDropPoints(): Promise<DropPointRecord[]>;
  upsertRequest(request: RequestRecord): Promise<RequestRecord>;
  listRequests(): Promise<RequestRecord[]>;
  upsertRequestLine(line: RequestLineRecord): Promise<RequestLineRecord>;
  listRequestLines(requestId?: string): Promise<RequestLineRecord[]>;
  replay(): Promise<StoreReplayResult>;
  exportBytes(): Uint8Array;
  importBytes(bytes: Uint8Array): Promise<void>;
  close(): void;
}

export interface SqlJsLedgerStoreOptions {
  locateWasm?: (file: string) => string;
  onPersist?: (bytes: Uint8Array) => void | Promise<void>;
}

const ALL_TYPES: EventType[] = ['receipt', 'issue', 'transfer', 'adjust', 'expire'];
const DEFAULT_DEVICE_ID = 'local-device';

type Db = {
  run(sql: string, params?: unknown[]): Db;
  exec(sql: string): unknown;
  prepare(sql: string): {
    bind(values: unknown[]): boolean;
    step(): boolean;
    getAsObject(): Record<string, unknown>;
    free(): boolean;
  };
  export(): Uint8Array;
  close(): void;
};

type SqlStatic = { Database: new (data?: Uint8Array) => Db };

class SqlJsLedgerStore implements LedgerStore {
  private db: Db | null = null;
  private sqlStatic: SqlStatic | null = null;
  private lastPersistedBytes: Uint8Array | null = null;
  private readonly opts: SqlJsLedgerStoreOptions;
  private readonly nextId = createUlidGenerator(
    () => Date.now(),
    () => Math.random(),
  );

  constructor(opts: SqlJsLedgerStoreOptions = {}) {
    this.opts = opts;
  }

  private async loadSql(): Promise<SqlStatic> {
    if (this.sqlStatic) return this.sqlStatic;
    const mod = (await import('sql.js')) as unknown as {
      default: (config?: { locateFile?: (file: string) => string }) => Promise<SqlStatic>;
    };
    const initSqlJs = mod.default;
    this.sqlStatic = this.opts.locateWasm
      ? await initSqlJs({ locateFile: (file) => this.opts.locateWasm!(file) })
      : await initSqlJs();
    return this.sqlStatic;
  }

  private openDatabase(bytes?: Uint8Array): Db {
    if (!this.sqlStatic) throw new Error('LedgerStore engine not loaded: call init() first');
    const db = bytes ? new this.sqlStatic.Database(bytes) : new this.sqlStatic.Database();
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(SCHEMA_SQL);
    // Migrate pre-S-6 persisted DBs (CREATE TABLE IF NOT EXISTS never adds
    // columns): add dest_depot_id / item weight columns when missing.
    const cols = (table: string): Set<string> => {
      const stmt = db.prepare(`PRAGMA table_info(${table})`);
      const names = new Set<string>();
      try {
        while (stmt.step()) names.add(String(stmt.getAsObject().name));
      } finally {
        stmt.free();
      }
      return names;
    };
    if (!cols('stock_events').has('dest_depot_id')) {
      db.exec('ALTER TABLE stock_events ADD COLUMN dest_depot_id TEXT REFERENCES depots(id)');
    }
    const itemCols = cols('items');
    if (!itemCols.has('unit_weight_kg')) db.exec('ALTER TABLE items ADD COLUMN unit_weight_kg REAL');
    if (!itemCols.has('unit_volume_m3')) db.exec('ALTER TABLE items ADD COLUMN unit_volume_m3 REAL');
    return db;
  }

  async init(): Promise<void> {
    if (this.db) return;
    await this.loadSql();
    this.db = this.openDatabase();
  }

  private requireDb(): Db {
    if (!this.db) throw new Error('LedgerStore not initialized: call init() first');
    return this.db;
  }

  private queryAll(sql: string, params: unknown[] = []): Record<string, unknown>[] {
    const db = this.requireDb();
    const stmt = db.prepare(sql);
    try {
      if (params.length > 0) stmt.bind(params);
      const rows: Record<string, unknown>[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  }

  private runOne(sql: string, params: unknown[] = []): void {
    const db = this.requireDb();
    const stmt = db.prepare(sql);
    try {
      if (params.length > 0) stmt.bind(params);
      stmt.step();
    } finally {
      stmt.free();
    }
  }

  private async persist(): Promise<void> {
    const bytes = this.exportBytes();
    await this.opts.onPersist?.(bytes);
    this.lastPersistedBytes = bytes;
  }

  // Undo a committed-but-unpersisted write: restore the last durable
  // snapshot (or a fresh empty schema) so a retry cannot double-count.
  private restoreSnapshot(): void {
    this.db?.close();
    this.db = this.openDatabase(this.lastPersistedBytes ?? undefined);
  }

  async ensureDevice(id: string, name?: string): Promise<void> {
    this.requireDb();
    this.runOne('INSERT OR IGNORE INTO devices (id, name, last_sync_at) VALUES (?, ?, NULL)', [
      id,
      name ?? null,
    ]);
  }

  async upsertDepot(depot: DepotRecord): Promise<DepotRecord> {
    this.requireDb();
    this.runOne(
      `INSERT INTO depots (id, name_fr, name_ar, wilaya_code, lat, lng) VALUES (?, ?, ?, ?, NULL, NULL)
       ON CONFLICT(id) DO UPDATE SET name_fr = excluded.name_fr, name_ar = excluded.name_ar, wilaya_code = excluded.wilaya_code`,
      [depot.id, depot.nameFr, depot.nameAr, depot.wilayaCode],
    );
    return depot;
  }

  // Caller owns any transaction (BEGIN already issued for batches).
  private upsertItemRow(item: ItemRecord): void {
    this.runOne(
      `INSERT INTO items (id, sku, name_fr, name_ar, unit, category, shelf_life_days, min_stock, unit_weight_kg, unit_volume_m3)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET sku = excluded.sku, name_fr = excluded.name_fr, name_ar = excluded.name_ar, unit = excluded.unit,
         category = excluded.category, shelf_life_days = excluded.shelf_life_days, min_stock = excluded.min_stock,
         unit_weight_kg = excluded.unit_weight_kg, unit_volume_m3 = excluded.unit_volume_m3`,
      [
        item.id,
        item.sku,
        item.nameFr,
        item.nameAr,
        item.unit,
        item.category ?? null,
        item.shelfLifeDays ?? null,
        item.minStock ?? null,
        item.unitWeightKg ?? null,
        item.unitVolumeM3 ?? null,
      ],
    );
  }

  async upsertItem(item: ItemRecord): Promise<ItemRecord> {
    this.requireDb();
    this.upsertItemRow(item);
    return item;
  }

  async upsertItemsBatch(items: ItemRecord[]): Promise<ItemRecord[]> {
    if (items.length === 0) return [];
    const db = this.requireDb();
    db.run('BEGIN');
    try {
      for (const item of items) this.upsertItemRow(item);
      db.run('COMMIT');
    } catch (err) {
      db.run('ROLLBACK');
      throw err;
    }
    // Persist once, after commit; a persist failure restores the last
    // durable snapshot (commitAndPersist), so the batch is all-or-nothing.
    return this.commitAndPersist([...items]);
  }

  async upsertDropPoint(drop: DropPointRecord): Promise<DropPointRecord> {
    this.requireDb();
    this.runOne(
      `INSERT INTO drop_points (id, label_fr, label_ar, lat, lng, window_start, window_end, origin_device_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)
       ON CONFLICT(id) DO UPDATE SET label_fr = excluded.label_fr, label_ar = excluded.label_ar,
         lat = excluded.lat, lng = excluded.lng, window_start = excluded.window_start, window_end = excluded.window_end`,
      [
        drop.id,
        drop.labelFr,
        drop.labelAr,
        drop.lat ?? null,
        drop.lng ?? null,
        drop.windowStart ?? null,
        drop.windowEnd ?? null,
      ],
    );
    return drop;
  }

  async listDropPoints(): Promise<DropPointRecord[]> {
    this.requireDb();
    return this.queryAll(
      'SELECT id, label_fr, label_ar, lat, lng, window_start, window_end FROM drop_points ORDER BY label_fr',
    ).map((r) => ({
      id: String(r.id),
      labelFr: String(r.label_fr),
      labelAr: String(r.label_ar),
      lat: r.lat == null ? null : Number(r.lat),
      lng: r.lng == null ? null : Number(r.lng),
      windowStart: r.window_start == null ? null : String(r.window_start),
      windowEnd: r.window_end == null ? null : String(r.window_end),
    }));
  }

  async upsertRequest(request: RequestRecord): Promise<RequestRecord> {
    this.requireDb();
    this.runOne(
      `INSERT INTO requests (id, unit_label_fr, unit_label_ar, depot_id, drop_point_id, priority, needed_by_fr, needed_by_ar, status, created_by, origin_device_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET unit_label_fr = excluded.unit_label_fr, unit_label_ar = excluded.unit_label_ar,
         depot_id = excluded.depot_id, drop_point_id = excluded.drop_point_id, priority = excluded.priority,
         needed_by_fr = excluded.needed_by_fr, needed_by_ar = excluded.needed_by_ar, status = excluded.status,
         created_by = excluded.created_by, origin_device_id = excluded.origin_device_id, updated_at = excluded.updated_at`,
      [
        request.id,
        request.unitFr,
        request.unitAr,
        request.depotId,
        request.dropPointId,
        request.priority,
        request.neededByFr,
        request.neededByAr,
        request.status,
        request.createdBy,
        request.originDeviceId,
        request.updatedAt,
      ],
    );
    return request;
  }

  async listRequests(): Promise<RequestRecord[]> {
    this.requireDb();
    return this.queryAll(
      `SELECT id, unit_label_fr, unit_label_ar, depot_id, drop_point_id, priority, needed_by_fr, needed_by_ar, status, created_by, origin_device_id, updated_at
       FROM requests ORDER BY id`,
    ).map((r) => ({
      id: String(r.id),
      unitFr: String(r.unit_label_fr),
      unitAr: String(r.unit_label_ar),
      depotId: String(r.depot_id),
      dropPointId: String(r.drop_point_id),
      priority: r.priority as RequestRecord['priority'],
      neededByFr: String(r.needed_by_fr ?? ''),
      neededByAr: String(r.needed_by_ar ?? ''),
      status: String(r.status),
      createdBy: String(r.created_by ?? ''),
      originDeviceId: String(r.origin_device_id ?? ''),
      updatedAt: String(r.updated_at ?? ''),
    }));
  }

  async upsertRequestLine(line: RequestLineRecord): Promise<RequestLineRecord> {
    this.requireDb();
    this.runOne(
      `INSERT INTO request_lines (id, request_id, item_id, qty, origin_device_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET request_id = excluded.request_id, item_id = excluded.item_id,
         qty = excluded.qty, origin_device_id = excluded.origin_device_id, updated_at = excluded.updated_at`,
      [line.id, line.requestId, line.itemId, line.qty, line.originDeviceId, line.updatedAt],
    );
    return line;
  }

  async listRequestLines(requestId?: string): Promise<RequestLineRecord[]> {
    this.requireDb();
    const rows = requestId
      ? this.queryAll(
          'SELECT id, request_id, item_id, qty, origin_device_id, updated_at FROM request_lines WHERE request_id = ? ORDER BY id',
          [requestId],
        )
      : this.queryAll(
          'SELECT id, request_id, item_id, qty, origin_device_id, updated_at FROM request_lines ORDER BY id',
        );
    return rows.map((r) => ({
      id: String(r.id),
      requestId: String(r.request_id),
      itemId: String(r.item_id),
      qty: Number(r.qty),
      originDeviceId: String(r.origin_device_id ?? ''),
      updatedAt: String(r.updated_at ?? ''),
    }));
  }

  async markEventsSynced(ids: string[]): Promise<void> {
    const db = this.requireDb();
    if (ids.length === 0) return;
    const nowIso = new Date().toISOString();
    db.run('BEGIN');
    try {
      for (const id of ids) {
        this.runOne(
          `INSERT INTO event_sync (event_id, synced, updated_at) VALUES (?, 1, ?)
           ON CONFLICT(event_id) DO UPDATE SET synced = 1, updated_at = excluded.updated_at`,
          [id, nowIso],
        );
      }
      db.run('COMMIT');
    } catch (err) {
      db.run('ROLLBACK');
      throw err;
    }
    await this.commitAndPersist(undefined);
  }

  private buildRecord(input: AppendEventInput): StockEventRecord {
    // S-6 destination rules (store layer): transfer requires a distinct
    // destination; non-transfers must not carry one.
    const destDepotId = input.destDepotId ?? null;
    if (input.type === 'transfer') {
      if (!destDepotId) throw new Error('ERR_DEST_REQUIRED: transfer requires destDepotId');
      if (destDepotId === input.depotId)
        throw new Error('ERR_DEST_SAME: transfer destination must differ from source depot');
    } else if (destDepotId) {
      throw new Error('ERR_DEST_FORBIDDEN: only transfer events carry destDepotId');
    }
    const nowIso = new Date().toISOString();
    return {
      id: input.id ?? this.nextId(),
      originDeviceId: input.originDeviceId ?? DEFAULT_DEVICE_ID,
      depotId: input.depotId,
      destDepotId,
      itemId: input.itemId,
      type: input.type,
      qtySigned: input.qtySigned,
      refDoc: input.refDoc,
      actor: input.actor,
      occurredAt: input.occurredAt ?? nowIso,
      recordedAt: input.recordedAt ?? input.occurredAt ?? nowIso,
      note: input.note ?? '',
      updatedAt: nowIso,
      synced: false,
    };
  }

  // Caller owns the transaction (BEGIN already issued).
  private insertRecord(record: StockEventRecord): void {
    // Referenced rows must exist (FK on): auto-register the device.
    this.runOne('INSERT OR IGNORE INTO devices (id, name, last_sync_at) VALUES (?, NULL, NULL)', [
      record.originDeviceId,
    ]);
    this.runOne(
      `INSERT INTO stock_events
         (id, origin_device_id, depot_id, dest_depot_id, item_id, type, qty_signed, ref_doc, actor, occurred_at, recorded_at, note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        record.originDeviceId,
        record.depotId,
        record.destDepotId ?? null,
        record.itemId,
        record.type,
        record.qtySigned,
        record.refDoc,
        record.actor,
        record.occurredAt,
        record.recordedAt,
        record.note,
        record.updatedAt,
      ],
    );
    // Outbox row in the same transaction: every event starts unsynced.
    this.runOne('INSERT OR IGNORE INTO event_sync (event_id, synced, updated_at) VALUES (?, 0, ?)', [
      record.id,
      record.updatedAt,
    ]);
    // S-6: source cell loses qty_signed; destination cell gains -qty_signed.
    const updateCell = (cellDepotId: string): void => {
      const totals = this.queryAll(
        `SELECT COALESCE(SUM(qty_signed), 0) AS on_hand FROM stock_events
         WHERE depot_id = ? AND item_id = ?`,
        [cellDepotId, record.itemId],
      );
      const destCredits = this.queryAll(
        `SELECT COALESCE(SUM(-qty_signed), 0) AS on_hand FROM stock_events
         WHERE dest_depot_id = ? AND item_id = ? AND type = 'transfer'`,
        [cellDepotId, record.itemId],
      );
      const onHand = Number(totals[0]?.on_hand ?? 0) + Number(destCredits[0]?.on_hand ?? 0);
      this.runOne(
        `INSERT INTO stock_levels (depot_id, item_id, on_hand, as_of_event_id) VALUES (?, ?, ?, ?)
         ON CONFLICT(depot_id, item_id) DO UPDATE SET on_hand = excluded.on_hand, as_of_event_id = excluded.as_of_event_id`,
        [cellDepotId, record.itemId, onHand, record.id],
      );
    };
    updateCell(record.depotId);
    if (record.type === 'transfer' && record.destDepotId) updateCell(record.destDepotId);
  }

  // Durable before visible: persistence completes before resolving; on
  // persist failure the in-memory DB is restored to the last durable
  // snapshot so a user retry cannot double-count the event.
  private async commitAndPersist<T>(records: T): Promise<T> {
    try {
      await this.persist();
    } catch (err) {
      this.restoreSnapshot();
      throw err;
    }
    return records;
  }

  async appendEvent(input: AppendEventInput): Promise<StockEventRecord> {
    const db = this.requireDb();
    const record = this.buildRecord(input);
    db.run('BEGIN');
    try {
      this.insertRecord(record);
      db.run('COMMIT');
    } catch (err) {
      db.run('ROLLBACK');
      throw err;
    }
    return this.commitAndPersist(record);
  }

  async appendEventIfAbsent(
    input: AppendEventInput,
    absent: { eventId?: string; refNote?: string },
  ): Promise<AppendIfAbsentResult> {
    const db = this.requireDb();
    if (!absent.eventId && !absent.refNote) {
      throw new Error('appendEventIfAbsent: absent.eventId or absent.refNote required');
    }
    const record = this.buildRecord(input);
    db.run('BEGIN');
    try {
      // Fresh check inside the same transaction as the insert: no
      // interleaving write (same tab) can slip between check and
      // append; cross-tab interleaving is excluded by the caller
      // holding the ledger write lock across reload+append+persist.
      if (absent.eventId) {
        const hit = this.queryAll('SELECT 1 AS found FROM stock_events WHERE id = ? LIMIT 1', [
          absent.eventId,
        ]);
        if (hit.length > 0) {
          db.run('ROLLBACK');
          return { status: 'duplicate' };
        }
      }
      if (absent.refNote) {
        const hit = this.queryAll('SELECT 1 AS found FROM stock_events WHERE note = ? LIMIT 1', [
          absent.refNote,
        ]);
        if (hit.length > 0) {
          db.run('ROLLBACK');
          return { status: 'duplicate' };
        }
      }
      this.insertRecord(record);
      db.run('COMMIT');
    } catch (err) {
      db.run('ROLLBACK');
      throw err;
    }
    return { status: 'written', record: await this.commitAndPersist(record) };
  }

  async appendEventsBatch(inputs: AppendEventInput[]): Promise<StockEventRecord[]> {
    const db = this.requireDb();
    const records = inputs.map((input) => this.buildRecord(input));
    db.run('BEGIN');
    try {
      for (const record of records) this.insertRecord(record);
      db.run('COMMIT');
    } catch (err) {
      db.run('ROLLBACK');
      throw err;
    }
    return this.commitAndPersist(records);
  }

  async listEvents(): Promise<StockEventRecord[]> {
    this.requireDb();
    const rows = this.queryAll(
      `SELECT e.id, e.origin_device_id, e.depot_id, e.dest_depot_id, e.item_id, e.type, e.qty_signed, e.ref_doc, e.actor, e.occurred_at, e.recorded_at, e.note, e.updated_at,
              COALESCE(s.synced, 0) AS synced
       FROM stock_events e LEFT JOIN event_sync s ON s.event_id = e.id
       ORDER BY e.occurred_at, e.id`,
    );
    return rows.map((r) => ({
      id: String(r.id),
      originDeviceId: String(r.origin_device_id),
      depotId: String(r.depot_id),
      destDepotId: r.dest_depot_id == null ? null : String(r.dest_depot_id),
      itemId: String(r.item_id),
      type: r.type as EventType,
      qtySigned: Number(r.qty_signed),
      refDoc: String(r.ref_doc),
      actor: String(r.actor),
      occurredAt: String(r.occurred_at),
      recordedAt: String(r.recorded_at),
      note: String(r.note),
      updatedAt: String(r.updated_at),
      synced: Number(r.synced) === 1,
    }));
  }

  async listItems(): Promise<ItemRecord[]> {
    this.requireDb();
    return this.queryAll(
      'SELECT id, sku, name_fr, name_ar, unit, category, shelf_life_days, min_stock, unit_weight_kg, unit_volume_m3 FROM items ORDER BY sku',
    ).map((r) => ({
      id: String(r.id),
      sku: String(r.sku),
      nameFr: String(r.name_fr),
      nameAr: String(r.name_ar),
      unit: String(r.unit ?? ''),
      category: r.category == null ? undefined : String(r.category),
      shelfLifeDays: r.shelf_life_days == null ? null : Number(r.shelf_life_days),
      minStock: r.min_stock == null ? null : Number(r.min_stock),
      unitWeightKg: r.unit_weight_kg == null ? null : Number(r.unit_weight_kg),
      unitVolumeM3: r.unit_volume_m3 == null ? null : Number(r.unit_volume_m3),
    }));
  }

  async listDepots(): Promise<DepotRecord[]> {
    this.requireDb();
    return this.queryAll(
      'SELECT id, name_fr, name_ar, wilaya_code FROM depots ORDER BY wilaya_code',
    ).map((r) => ({
      id: String(r.id),
      nameFr: String(r.name_fr),
      nameAr: String(r.name_ar),
      wilayaCode: String(r.wilaya_code),
    }));
  }

  async replay(): Promise<StoreReplayResult> {
    this.requireDb();
    const byType = Object.fromEntries(ALL_TYPES.map((t) => [t, 0])) as Record<
      EventType,
      number
    >;
    for (const row of this.queryAll(
      'SELECT type, COALESCE(SUM(qty_signed), 0) AS total FROM stock_events GROUP BY type',
    )) {
      byType[row.type as EventType] = Number(row.total);
    }
    // S-6: on-hand per item = source effects + destination credits; a
    // transfer therefore nets 0 globally per item (byType.transfer stays
    // the signed display sum). grandNet = sum of all depot/item cells.
    const deltaUnion = `
      SELECT depot_id AS depot_id, item_id AS item_id, qty_signed AS delta FROM stock_events
      UNION ALL
      SELECT dest_depot_id AS depot_id, item_id AS item_id, -qty_signed AS delta
      FROM stock_events WHERE type = 'transfer' AND dest_depot_id IS NOT NULL`;
    const byItem = this.queryAll(
      `SELECT i.id AS item_id, i.name_fr AS item_name,
              COALESCE((SELECT SUM(d.delta) FROM (${deltaUnion}) d WHERE d.item_id = i.id), 0) AS on_hand,
              (SELECT COUNT(*) FROM stock_events e WHERE e.item_id = i.id) AS event_count
       FROM items i
       WHERE EXISTS (SELECT 1 FROM stock_events e WHERE e.item_id = i.id)
       ORDER BY i.sku`,
    ).map((r) => ({
      itemId: String(r.item_id),
      itemName: String(r.item_name),
      onHand: Number(r.on_hand),
      eventCount: Number(r.event_count),
    }));
    const byDepotItem = this.queryAll(
      `SELECT d.depot_id AS depot_id, d.item_id AS item_id, i.name_fr AS item_name,
              SUM(d.delta) AS on_hand, COUNT(*) AS event_count
       FROM (${deltaUnion}) d JOIN items i ON i.id = d.item_id
       GROUP BY d.depot_id, d.item_id ORDER BY i.sku, d.depot_id`,
    ).map((r) => ({
      depotId: String(r.depot_id),
      itemId: String(r.item_id),
      itemName: String(r.item_name),
      onHand: Number(r.on_hand),
      eventCount: Number(r.event_count),
    }));
    const grandNet = byDepotItem.reduce((acc, r) => acc + r.onHand, 0);
    const totalCount = this.queryAll('SELECT COUNT(*) AS c FROM stock_events');
    return {
      byType,
      byItem,
      byDepotItem,
      grandNet,
      eventCount: Number(totalCount[0]?.c ?? 0),
    };
  }

  exportBytes(): Uint8Array {
    return this.requireDb().export();
  }

  async importBytes(bytes: Uint8Array): Promise<void> {
    if (!this.db) await this.init();
    const fresh = this.openDatabase(bytes);
    this.db?.close();
    this.db = fresh;
    await this.persist();
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }
}

export function createSqlJsLedgerStore(
  opts: SqlJsLedgerStoreOptions = {},
): Promise<LedgerStore> {
  return Promise.resolve(new SqlJsLedgerStore(opts));
}
