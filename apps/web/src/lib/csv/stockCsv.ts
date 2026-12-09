import type { AppendEventInput, EventType, StockEventRecord } from '../types.ts';
import { normalizeIsoDateTime, parseCsv, serializeCsv } from './parser.ts';
import { sha256Hex } from './sha256.ts';

/**
 * Stock-sheet CSV import/export aligned with the v1 data model
 * (Item / StockEvent). This library is pure: it never writes to the
 * store. Import produces a *plan* (dry-run report + AppendEventInput[]
 * rows); the caller decides whether to append them. Export is the
 * inverse, so export -> import reproduces identical canonical events
 * (AC-6 round-trip, minus store-generated ids which CSV does not carry).
 *
 * Sign convention (qty_signed): receipt > 0, issue/expire < 0,
 * transfer/adjust any non-zero. Zero is always rejected.
 */

export interface CsvRowError {
  /** Logical CSV record number: header = 1, first data row = 2. */
  row: number;
  field?: string;
  code: string;
  message: string;
}

export interface CsvItemDraft {
  sku: string;
  nameAr: string;
  nameFr: string;
  unit: string;
  /** null when the sheet leaves min_stock empty. */
  minStock: number | null;
  category: string | null;
  shelfLifeDays: number | null;
  unitWeightKg: number | null;
  unitVolumeM3: number | null;
}

export interface ItemsParseResult {
  items: CsvItemDraft[];
  errors: CsvRowError[];
  totalRows: number;
}

export type SkuToItemId =
  | ReadonlyMap<string, string>
  | Readonly<Record<string, string>>;

export interface PlanImportContext {
  depotId: string;
  itemsBySku?: SkuToItemId;
  /** Alternative to itemsBySku: known items with id + sku. */
  items?: readonly { id: string; sku: string }[];
  originDeviceId?: string;
  /** Known depots for resolving the optional dest_depot_id column by id,
   * wilayaCode, or French name (S-6). */
  depots?: readonly { id: string; wilayaCode?: string; nameFr?: string }[];
  /** Fallback destination for transfer rows with a blank dest column. */
  defaultDestDepotId?: string;
}

export interface ImportPlan {
  events: AppendEventInput[];
  errors: CsvRowError[];
  /** Rows that passed validation and would be appended. */
  wouldImportCount: number;
  /** Non-blank data rows seen (valid + invalid). */
  totalRows: number;
}

export interface StockBackup {
  events: StockEventRecord[];
  exported_at: string;
  device_id: string;
  sha256: string;
}

export interface BackupVerifyResult {
  ok: boolean;
  errors: { code: string; message: string }[];
  eventCount: number;
}

const ITEM_COLUMNS = ['sku', 'name_ar', 'name_fr', 'unit', 'min_stock'] as const;
/** Optional items columns (absent header = unset, never invented). */
const ITEM_OPTIONAL_COLUMNS = [
  'category',
  'shelf_life_days',
  'unit_weight_kg',
  'unit_volume_m3',
] as const;
const EVENT_COLUMNS = [
  'sku',
  'type',
  'qty_signed',
  'ref_doc',
  'actor',
  'occurred_at',
  'note',
] as const;
/** Optional events column: transfer destination depot (S-6). */
const EVENT_OPTIONAL_COLUMNS = ['dest_depot_id'] as const;
const ITEM_EXPORT_COLUMNS = [...ITEM_COLUMNS, ...ITEM_OPTIONAL_COLUMNS] as const;
const EVENT_EXPORT_COLUMNS = [...EVENT_COLUMNS, ...EVENT_OPTIONAL_COLUMNS] as const;

const EVENT_TYPES: readonly EventType[] = [
  'receipt',
  'issue',
  'transfer',
  'adjust',
  'expire',
];

const INTEGER_RE = /^[+-]?\d+$/;

function headerMap(
  rows: string[][],
  expected: readonly string[],
  optional: readonly string[] = [],
): { index: Map<string, number>; width: number; errors: CsvRowError[] } {
  const errors: CsvRowError[] = [];
  const width = expected.length;
  if (rows.length === 0) {
    errors.push({
      row: 1,
      code: 'missing_column',
      message: `empty CSV: expected header ${expected.join(',')}`,
    });
    return { index: new Map(), width, errors };
  }
  const header = rows[0].map((cell) => cell.trim());
  const index = new Map<string, number>();
  header.forEach((name, i) => {
    if (index.has(name)) {
      errors.push({
        row: 1,
        field: name,
        code: 'duplicate_column',
        message: `duplicate column "${name}" in header`,
      });
    } else {
      index.set(name, i);
    }
    if (
      !(expected as readonly string[]).includes(name) &&
      !(optional as readonly string[]).includes(name)
    ) {
      errors.push({
        row: 1,
        field: name,
        code: 'unknown_column',
        message: `unknown column "${name}" (expected ${expected.join(',')})`,
      });
    }
  });
  for (const name of expected) {
    if (!index.has(name)) {
      errors.push({
        row: 1,
        field: name,
        code: 'missing_column',
        message: `missing required column "${name}"`,
      });
    }
  }
  return { index, width: header.length, errors };
}

function isBlankRow(row: string[]): boolean {
  return row.every((cell) => cell.trim() === '');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareEvents(a: StockEventRecord, b: StockEventRecord): number {
  const ta = Date.parse(a.occurredAt);
  const tb = Date.parse(b.occurredAt);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
  if (ta !== tb || (!Number.isFinite(ta) && !Number.isFinite(tb))) {
    const byText = compareText(String(a.occurredAt), String(b.occurredAt));
    if (byText !== 0) return byText;
  }
  return (
    compareText(String(a.id), String(b.id)) ||
    compareText(String(a.itemId), String(b.itemId)) ||
    compareText(String(a.refDoc), String(b.refDoc))
  );
}

function canonicalRecord(event: StockEventRecord): StockEventRecord {
  const norm = (v: string) => normalizeIsoDateTime(String(v ?? '')) ?? String(v ?? '');
  return {
    id: String(event.id ?? ''),
    originDeviceId: String(event.originDeviceId ?? ''),
    depotId: String(event.depotId ?? ''),
    destDepotId: event.destDepotId ?? null,
    itemId: String(event.itemId ?? ''),
    type: event.type,
    qtySigned: event.qtySigned,
    refDoc: String(event.refDoc ?? ''),
    actor: String(event.actor ?? ''),
    occurredAt: norm(event.occurredAt),
    recordedAt: norm(event.recordedAt),
    note: String(event.note ?? ''),
    updatedAt: norm(event.updatedAt),
  };
}

function canonicalizeEvents(
  events: readonly StockEventRecord[],
): StockEventRecord[] {
  return [...events].sort(compareEvents).map(canonicalRecord);
}

/**
 * Canonical JSON for a ledger: events sorted by (occurred_at, id),
 * fixed key order, timestamps normalized to UTC ISO. This is the
 * string the backup sha256 covers, so `+01:00` and `Z` spellings of
 * the same instant hash identically.
 */
export function canonicalEventsJson(events: readonly StockEventRecord[]): string {
  return JSON.stringify(canonicalizeEvents(events));
}

function tryParse(text: string): { rows: string[][]; error: CsvRowError | null } {
  try {
    return { rows: parseCsv(text), error: null };
  } catch (err) {
    return {
      rows: [],
      error: {
        row: 1,
        code: 'csv_parse_error',
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

// --- Items ---------------------------------------------------------------

export function parseItemsCsv(text: string): ItemsParseResult {
  const { rows, error } = tryParse(text);
  if (error) return { items: [], errors: [error], totalRows: 0 };
  const { index, width, errors } = headerMap(rows, ITEM_COLUMNS, ITEM_OPTIONAL_COLUMNS);
  const items: CsvItemDraft[] = [];
  let totalRows = 0;
  if (errors.some((e) => e.code === 'missing_column')) {
    return { items, errors, totalRows };
  }
  const seenSku = new Set<string>();
  const col = (row: string[], name: string) => row[index.get(name) ?? -1] ?? '';

  rows.slice(1).forEach((row, i) => {
    const rowNo = i + 2;
    if (isBlankRow(row)) return;
    totalRows += 1;
    if (row.length !== width) {
      errors.push({
        row: rowNo,
        code: 'wrong_field_count',
        message: `expected ${width} fields, got ${row.length}`,
      });
      return;
    }
    const rowErrors: CsvRowError[] = [];
    const sku = col(row, 'sku').trim();
    const nameAr = col(row, 'name_ar').trim();
    const nameFr = col(row, 'name_fr').trim();
    const unit = col(row, 'unit').trim();
    const minRaw = col(row, 'min_stock').trim();

    if (!sku) {
      rowErrors.push({ row: rowNo, field: 'sku', code: 'missing_required', message: 'sku is required' });
    } else if (seenSku.has(sku)) {
      rowErrors.push({ row: rowNo, field: 'sku', code: 'duplicate_sku', message: `duplicate sku "${sku}"` });
    }
    if (sku) seenSku.add(sku);
    if (!nameAr) {
      rowErrors.push({ row: rowNo, field: 'name_ar', code: 'missing_required', message: 'name_ar is required' });
    }
    if (!nameFr) {
      rowErrors.push({ row: rowNo, field: 'name_fr', code: 'missing_required', message: 'name_fr is required' });
    }
    let minStock: number | null = null;
    if (minRaw !== '') {
      if (!INTEGER_RE.test(minRaw) || Number(minRaw) < 0 || !Number.isSafeInteger(Number(minRaw))) {
        rowErrors.push({
          row: rowNo,
          field: 'min_stock',
          code: 'invalid_min_stock',
          message: `min_stock must be a non-negative integer, got "${minRaw}"`,
        });
      } else {
        minStock = Number(minRaw);
      }
    }
    const opt = (name: string): string =>
      index.has(name) ? col(row, name).trim() : '';
    const category = opt('category') || null;
    let shelfLifeDays: number | null = null;
    const shelfRaw = opt('shelf_life_days');
    if (shelfRaw !== '') {
      if (!INTEGER_RE.test(shelfRaw) || Number(shelfRaw) <= 0 || !Number.isSafeInteger(Number(shelfRaw))) {
        rowErrors.push({
          row: rowNo,
          field: 'shelf_life_days',
          code: 'invalid_shelf_life',
          message: `shelf_life_days must be a positive integer, got "${shelfRaw}"`,
        });
      } else shelfLifeDays = Number(shelfRaw);
    }
    const parseDecimal = (
      name: string,
      code: string,
    ): number | null => {
      const raw = opt(name);
      if (raw === '') return null;
      if (!/^\d+(\.\d+)?$/.test(raw)) {
        rowErrors.push({
          row: rowNo,
          field: name,
          code,
          message: `${name} must be a non-negative decimal, got "${raw}"`,
        });
        return null;
      }
      return Number(raw);
    };
    const unitWeightKg = parseDecimal('unit_weight_kg', 'invalid_weight');
    const unitVolumeM3 = parseDecimal('unit_volume_m3', 'invalid_volume');
    if (rowErrors.length > 0) {
      errors.push(...rowErrors);
      return;
    }
    items.push({
      sku,
      nameAr,
      nameFr,
      unit,
      minStock,
      category,
      shelfLifeDays,
      unitWeightKg,
      unitVolumeM3,
    });
  });
  return { items, errors, totalRows };
}

export interface ExportableItem {
  sku: string;
  nameAr: string;
  nameFr: string;
  unit: string;
  minStock?: number | null;
  category?: string | null;
  shelfLifeDays?: number | null;
  unitWeightKg?: number | null;
  unitVolumeM3?: number | null;
}

export function exportItemsCsv(items: readonly ExportableItem[]): string {
  const sorted = [...items].sort((a, b) => compareText(a.sku, b.sku));
  const num = (v: number | null | undefined): string =>
    v === null || v === undefined ? '' : String(v);
  return serializeCsv([
    [...ITEM_EXPORT_COLUMNS],
    ...sorted.map((item) => [
      item.sku,
      item.nameAr,
      item.nameFr,
      item.unit,
      num(item.minStock),
      item.category ?? '',
      num(item.shelfLifeDays),
      num(item.unitWeightKg),
      num(item.unitVolumeM3),
    ]),
  ]);
}

// --- Events ----------------------------------------------------------------

function skuMapFromContext(ctx: PlanImportContext): Map<string, string> {
  const map = new Map<string, string>();
  if (ctx.itemsBySku instanceof Map) {
    for (const [sku, id] of ctx.itemsBySku) map.set(sku, id);
  } else if (ctx.itemsBySku) {
    for (const [sku, id] of Object.entries(ctx.itemsBySku)) map.set(sku, id);
  }
  for (const item of ctx.items ?? []) {
    map.set(item.sku, item.id);
  }
  return map;
}

export function planStockEventImport(
  text: string,
  ctx: PlanImportContext,
): ImportPlan {
  if (!ctx.depotId) throw new Error('planStockEventImport: depotId is required');
  const skuToItemId = skuMapFromContext(ctx);
  if (skuToItemId.size === 0 && !ctx.items && !ctx.itemsBySku) {
    throw new Error('planStockEventImport: itemsBySku or items is required');
  }
  const { rows, error } = tryParse(text);
  if (error) return { events: [], errors: [error], wouldImportCount: 0, totalRows: 0 };
  const { index, width, errors } = headerMap(rows, EVENT_COLUMNS, EVENT_OPTIONAL_COLUMNS);
  const resolveDest = (raw: string): string | undefined => {
    if (!raw) return ctx.defaultDestDepotId;
    const depot = (ctx.depots ?? []).find(
      (d) => d.id === raw || d.wilayaCode === raw || d.nameFr === raw,
    );
    return depot?.id;
  };
  const events: AppendEventInput[] = [];
  let totalRows = 0;
  if (errors.some((e) => e.code === 'missing_column')) {
    return { events, errors, wouldImportCount: 0, totalRows };
  }
  const col = (row: string[], name: string) => row[index.get(name) ?? -1] ?? '';

  rows.slice(1).forEach((row, i) => {
    const rowNo = i + 2;
    if (isBlankRow(row)) return;
    totalRows += 1;
    if (row.length !== width) {
      errors.push({
        row: rowNo,
        code: 'wrong_field_count',
        message: `expected ${width} fields, got ${row.length}`,
      });
      return;
    }
    const rowErrors: CsvRowError[] = [];
    const sku = col(row, 'sku').trim();
    const typeRaw = col(row, 'type').trim();
    const qtyRaw = col(row, 'qty_signed').trim();
    const refDoc = col(row, 'ref_doc').trim();
    const actor = col(row, 'actor').trim();
    const occurredRaw = col(row, 'occurred_at').trim();
    const note = col(row, 'note');

    let itemId: string | undefined;
    if (!sku) {
      rowErrors.push({ row: rowNo, field: 'sku', code: 'missing_required', message: 'sku is required' });
    } else if (!skuToItemId.has(sku)) {
      rowErrors.push({ row: rowNo, field: 'sku', code: 'unknown_sku', message: `unknown sku "${sku}"` });
    } else {
      itemId = skuToItemId.get(sku);
    }

    let type: EventType | undefined;
    if (!typeRaw) {
      rowErrors.push({ row: rowNo, field: 'type', code: 'missing_required', message: 'type is required' });
    } else if (!(EVENT_TYPES as readonly string[]).includes(typeRaw)) {
      rowErrors.push({
        row: rowNo,
        field: 'type',
        code: 'invalid_type',
        message: `type must be one of ${EVENT_TYPES.join(', ')}, got "${typeRaw}"`,
      });
    } else {
      type = typeRaw as EventType;
    }

    let qtySigned: number | undefined;
    if (!qtyRaw) {
      rowErrors.push({ row: rowNo, field: 'qty_signed', code: 'missing_required', message: 'qty_signed is required' });
    } else if (!INTEGER_RE.test(qtyRaw) || !Number.isSafeInteger(Number(qtyRaw))) {
      rowErrors.push({
        row: rowNo,
        field: 'qty_signed',
        code: 'invalid_qty',
        message: `qty_signed must be an integer, got "${qtyRaw}"`,
      });
    } else if (Number(qtyRaw) === 0) {
      rowErrors.push({
        row: rowNo,
        field: 'qty_signed',
        code: 'invalid_qty',
        message: 'qty_signed must be non-zero',
      });
    } else {
      qtySigned = Number(qtyRaw);
      if (type === 'receipt' && qtySigned < 0) {
        rowErrors.push({
          row: rowNo,
          field: 'qty_signed',
          code: 'invalid_qty_sign',
          message: 'receipt qty_signed must be positive',
        });
      } else if ((type === 'issue' || type === 'expire' || type === 'transfer') && qtySigned > 0) {
        rowErrors.push({
          row: rowNo,
          field: 'qty_signed',
          code: 'invalid_qty_sign',
          message: `${type} qty_signed must be negative`,
        });
      }
    }

    let occurredAt: string | undefined;
    if (!occurredRaw) {
      rowErrors.push({ row: rowNo, field: 'occurred_at', code: 'missing_required', message: 'occurred_at is required' });
    } else {
      occurredAt = normalizeIsoDateTime(occurredRaw) ?? undefined;
      if (!occurredAt) {
        rowErrors.push({
          row: rowNo,
          field: 'occurred_at',
          code: 'invalid_date',
          message: `occurred_at must be ISO 8601, got "${occurredRaw}"`,
        });
      }
    }

    if (!refDoc) {
      rowErrors.push({ row: rowNo, field: 'ref_doc', code: 'missing_required', message: 'ref_doc is required' });
    }
    if (!actor) {
      rowErrors.push({ row: rowNo, field: 'actor', code: 'missing_required', message: 'actor is required' });
    }
    if (type === 'adjust' && note.trim() === '') {
      rowErrors.push({ row: rowNo, field: 'note', code: 'missing_required', message: 'note is required for adjust' });
    }
    // S-6 destination column (optional header; blank falls back to ctx default).
    const destRaw = index.has('dest_depot_id') ? col(row, 'dest_depot_id').trim() : '';
    let destDepotId: string | undefined;
    if (type === 'transfer') {
      destDepotId = resolveDest(destRaw);
      if (destRaw && !destDepotId) {
        rowErrors.push({
          row: rowNo,
          field: 'dest_depot_id',
          code: 'unknown_dest_depot',
          message: `unknown destination depot "${destRaw}"`,
        });
      } else if (!destDepotId) {
        rowErrors.push({
          row: rowNo,
          field: 'dest_depot_id',
          code: 'dest_required',
          message: 'transfer requires dest_depot_id',
        });
      } else if (destDepotId === ctx.depotId) {
        rowErrors.push({
          row: rowNo,
          field: 'dest_depot_id',
          code: 'dest_same',
          message: 'transfer destination must differ from source depot',
        });
      }
    } else if (destRaw) {
      rowErrors.push({
        row: rowNo,
        field: 'dest_depot_id',
        code: 'dest_forbidden',
        message: 'only transfer rows may carry dest_depot_id',
      });
    }

    if (rowErrors.length > 0 || !itemId || !type || qtySigned === undefined || !occurredAt) {
      errors.push(...rowErrors);
      return;
    }
    events.push({
      ...(ctx.originDeviceId ? { originDeviceId: ctx.originDeviceId } : {}),
      depotId: ctx.depotId,
      ...(type === 'transfer' && destDepotId ? { destDepotId } : {}),
      itemId,
      type,
      qtySigned,
      refDoc,
      actor,
      occurredAt,
      note,
    });
  });
  return { events, errors, wouldImportCount: events.length, totalRows };
}

export type ItemIdToSku =
  | ReadonlyMap<string, { sku: string } | string>
  | Readonly<Record<string, { sku: string } | string>>;

function skuFromMap(map: ItemIdToSku, itemId: string): string | undefined {
  const entry =
    map instanceof Map
      ? map.get(itemId)
      : (map as Readonly<Record<string, { sku: string } | string>>)[itemId];
  if (entry === undefined) return undefined;
  return typeof entry === 'string' ? entry : entry.sku;
}

export function exportEventsCsv(
  events: readonly StockEventRecord[],
  itemsById: ItemIdToSku,
): string {
  const sorted = [...events].sort(compareEvents);
  return serializeCsv([
    [...EVENT_EXPORT_COLUMNS],
    ...sorted.map((event) => {
      const sku = skuFromMap(itemsById, event.itemId);
      if (!sku) {
        throw new Error(
          `exportEventsCsv: unknown itemId "${event.itemId}" (no sku mapping provided)`,
        );
      }
      return [
        sku,
        event.type,
        String(event.qtySigned),
        event.refDoc,
        event.actor,
        event.occurredAt,
        event.note,
        event.destDepotId ?? '',
      ];
    }),
  ]);
}

// --- Backup (AC-6) -----------------------------------------------------------

export interface CreateBackupOptions {
  deviceId: string;
  exportedAt?: string;
}

/**
 * Full events backup: JSON {events, exported_at, device_id, sha256}
 * where sha256 covers the canonical events JSON (see
 * canonicalEventsJson). Items travel separately (items CSV); this
 * bundle is the integrity-checked ledger snapshot.
 */
export async function createBackup(
  events: readonly StockEventRecord[],
  opts: CreateBackupOptions,
): Promise<StockBackup> {
  if (!opts.deviceId?.trim()) throw new Error('createBackup: deviceId is required');
  const exportedAt = opts.exportedAt ?? new Date().toISOString();
  if (!normalizeIsoDateTime(exportedAt)) {
    throw new Error(`createBackup: exportedAt must be ISO 8601, got "${exportedAt}"`);
  }
  const canonical = canonicalizeEvents(events);
  return {
    events: canonical,
    exported_at: exportedAt,
    device_id: opts.deviceId,
    sha256: await sha256Hex(JSON.stringify(canonical)),
  };
}

export async function verifyBackup(backup: unknown): Promise<BackupVerifyResult> {
  const shapeError = (message: string): BackupVerifyResult => ({
    ok: false,
    errors: [{ code: 'invalid_shape', message }],
    eventCount: 0,
  });
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) {
    return shapeError('backup must be an object');
  }
  const { events, exported_at, device_id, sha256 } = backup as Record<string, unknown>;
  if (!Array.isArray(events)) return shapeError('backup.events must be an array');
  if (typeof exported_at !== 'string' || !normalizeIsoDateTime(exported_at)) {
    return shapeError('backup.exported_at must be an ISO 8601 timestamp');
  }
  if (typeof device_id !== 'string' || !device_id.trim()) {
    return shapeError('backup.device_id must be a non-empty string');
  }
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
    return shapeError('backup.sha256 must be 64 lower-case hex characters');
  }
  let actual: string;
  try {
    actual = await sha256Hex(
      canonicalEventsJson(events as StockEventRecord[]),
    );
  } catch (err) {
    return shapeError(
      `could not canonicalize events: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (actual !== sha256) {
    return {
      ok: false,
      errors: [
        {
          code: 'checksum_mismatch',
          message: 'backup sha256 does not match the canonical events (contents were altered)',
        },
      ],
      eventCount: events.length,
    };
  }
  return { ok: true, errors: [], eventCount: events.length };
}
