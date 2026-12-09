import type {
  AppendEventInput,
  DepotRecord,
  EventType,
  ItemRecord,
  StockEventRecord,
  StoreReplayResult,
} from '../types.ts';
import { SCHEMA_SQL } from './schema.ts';
import { createUlidGenerator } from './ulid.ts';

export interface LedgerStore {
  init(): Promise<void>;
  ensureDevice(id: string, name?: string): Promise<void>;
  upsertDepot(depot: DepotRecord): Promise<DepotRecord>;
  upsertItem(item: ItemRecord): Promise<ItemRecord>;
  appendEvent(input: AppendEventInput): Promise<StockEventRecord>;
  listEvents(): Promise<StockEventRecord[]>;
  listItems(): Promise<ItemRecord[]>;
  listDepots(): Promise<DepotRecord[]>;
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

class SqlJsLedgerStore implements LedgerStore {
  private db: Db | null = null;
  private readonly opts: SqlJsLedgerStoreOptions;
  private readonly nextId = createUlidGenerator(
    () => Date.now(),
    () => Math.random(),
  );

  constructor(opts: SqlJsLedgerStoreOptions = {}) {
    this.opts = opts;
  }

  async init(): Promise<void> {
    if (this.db) return;
    const mod = (await import('sql.js')) as unknown as {
      default: (config?: { locateFile?: (file: string) => string }) => Promise<{
        Database: new (data?: Uint8Array) => Db;
      }>;
    };
    const initSqlJs = mod.default;
    const SQL = this.opts.locateWasm
      ? await initSqlJs({ locateFile: (file) => this.opts.locateWasm!(file) })
      : await initSqlJs();
    this.db = new SQL.Database();
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec(SCHEMA_SQL);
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
    await this.opts.onPersist?.(this.exportBytes());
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

  async upsertItem(item: ItemRecord): Promise<ItemRecord> {
    this.requireDb();
    this.runOne(
      `INSERT INTO items (id, sku, name_fr, name_ar, unit) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET sku = excluded.sku, name_fr = excluded.name_fr, name_ar = excluded.name_ar, unit = excluded.unit`,
      [item.id, item.sku, item.nameFr, item.nameAr, item.unit],
    );
    return item;
  }

  async appendEvent(input: AppendEventInput): Promise<StockEventRecord> {
    const db = this.requireDb();
    const nowIso = new Date().toISOString();
    const record: StockEventRecord = {
      id: input.id ?? this.nextId(),
      originDeviceId: input.originDeviceId ?? DEFAULT_DEVICE_ID,
      depotId: input.depotId,
      itemId: input.itemId,
      type: input.type,
      qtySigned: input.qtySigned,
      refDoc: input.refDoc,
      actor: input.actor,
      occurredAt: input.occurredAt ?? nowIso,
      recordedAt: input.recordedAt ?? input.occurredAt ?? nowIso,
      note: input.note ?? '',
      updatedAt: nowIso,
    };
    db.run('BEGIN');
    try {
      // Referenced rows must exist (FK on): auto-register the device.
      this.runOne('INSERT OR IGNORE INTO devices (id, name, last_sync_at) VALUES (?, NULL, NULL)', [
        record.originDeviceId,
      ]);
      this.runOne(
        `INSERT INTO stock_events
           (id, origin_device_id, depot_id, item_id, type, qty_signed, ref_doc, actor, occurred_at, recorded_at, note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          record.id,
          record.originDeviceId,
          record.depotId,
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
      const totals = this.queryAll(
        'SELECT COALESCE(SUM(qty_signed), 0) AS on_hand FROM stock_events WHERE depot_id = ? AND item_id = ?',
        [record.depotId, record.itemId],
      );
      this.runOne(
        `INSERT INTO stock_levels (depot_id, item_id, on_hand, as_of_event_id) VALUES (?, ?, ?, ?)
         ON CONFLICT(depot_id, item_id) DO UPDATE SET on_hand = excluded.on_hand, as_of_event_id = excluded.as_of_event_id`,
        [record.depotId, record.itemId, Number(totals[0]?.on_hand ?? 0), record.id],
      );
      db.run('COMMIT');
    } catch (err) {
      db.run('ROLLBACK');
      throw err;
    }
    // Durable before visible: persistence completes before resolving.
    await this.persist();
    return record;
  }

  async listEvents(): Promise<StockEventRecord[]> {
    this.requireDb();
    const rows = this.queryAll(
      `SELECT id, origin_device_id, depot_id, item_id, type, qty_signed, ref_doc, actor, occurred_at, recorded_at, note, updated_at
       FROM stock_events ORDER BY occurred_at, id`,
    );
    return rows.map((r) => ({
      id: String(r.id),
      originDeviceId: String(r.origin_device_id),
      depotId: String(r.depot_id),
      itemId: String(r.item_id),
      type: r.type as EventType,
      qtySigned: Number(r.qty_signed),
      refDoc: String(r.ref_doc),
      actor: String(r.actor),
      occurredAt: String(r.occurred_at),
      recordedAt: String(r.recorded_at),
      note: String(r.note),
      updatedAt: String(r.updated_at),
    }));
  }

  async listItems(): Promise<ItemRecord[]> {
    this.requireDb();
    return this.queryAll('SELECT id, sku, name_fr, name_ar, unit FROM items ORDER BY sku').map(
      (r) => ({
        id: String(r.id),
        sku: String(r.sku),
        nameFr: String(r.name_fr),
        nameAr: String(r.name_ar),
        unit: String(r.unit ?? ''),
      }),
    );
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
    const byItem = this.queryAll(
      `SELECT e.item_id AS item_id, i.name_fr AS item_name,
              COALESCE(SUM(e.qty_signed), 0) AS on_hand, COUNT(*) AS event_count
       FROM stock_events e JOIN items i ON i.id = e.item_id
       GROUP BY e.item_id ORDER BY i.sku`,
    ).map((r) => ({
      itemId: String(r.item_id),
      itemName: String(r.item_name),
      onHand: Number(r.on_hand),
      eventCount: Number(r.event_count),
    }));
    const grandNet = ALL_TYPES.reduce((acc, t) => acc + byType[t], 0);
    return { byType, byItem, grandNet, eventCount: byItem.reduce((a, r) => a + r.eventCount, 0) };
  }

  exportBytes(): Uint8Array {
    return this.requireDb().export();
  }

  async importBytes(bytes: Uint8Array): Promise<void> {
    if (!this.db) await this.init();
    const mod = (await import('sql.js')) as unknown as {
      default: (config?: { locateFile?: (file: string) => string }) => Promise<{
        Database: new (data?: Uint8Array) => Db;
      }>;
    };
    const SQL = this.opts.locateWasm
      ? await mod.default({ locateFile: (file) => this.opts.locateWasm!(file) })
      : await mod.default();
    const fresh = new SQL.Database(bytes);
    fresh.exec('PRAGMA foreign_keys = ON');
    fresh.exec(SCHEMA_SQL);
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
