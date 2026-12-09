import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  MAX_CSV_CHARS,
  MAX_CSV_ROWS,
  canonicalEventsJson,
  createBackup,
  exportEventsCsv,
  exportItemsCsv,
  parseCsv,
  parseItemsCsv,
  planStockEventImport,
  serializeCsv,
  sha256Hex,
  verifyBackup,
} from './index.ts';

const ITEMS_HEADER = 'sku,name_ar,name_fr,unit,min_stock';
const EVENTS_HEADER = 'sku,type,qty_signed,ref_doc,actor,occurred_at,note';
const itemsBySku = { 'CIM-425': 'item-ciment', 'ACI-HA10': 'item-acier' };

test('parseCsv handles BOM, CRLF, quoted commas and escaped quotes', () => {
  const text =
    '\uFEFFsku,name_ar,name_fr\r\n' +
    'CIM-425,"أسمنت, CPJ","Ciment ""CPJ"""\r\n';
  assert.deepEqual(parseCsv(text), [
    ['sku', 'name_ar', 'name_fr'],
    ['CIM-425', 'أسمنت, CPJ', 'Ciment "CPJ"'],
  ]);
});

test('parseCsv handles embedded newlines inside quoted fields', () => {
  assert.deepEqual(parseCsv('a,b\n"x\ny","say ""hi"""'), [
    ['a', 'b'],
    ['x\ny', 'say "hi"'],
  ]);
});

test('parseCsv rejects an unterminated quoted field', () => {
  assert.throws(() => parseCsv('a,b\n"never closed'), /unterminated/);
});

test('serializeCsv quotes fields containing comma, quote or newline', () => {
  assert.equal(
    serializeCsv([['a,b', 'x"y', 'line\nbreak', 'plain']]),
    '"a,b","x""y","line\nbreak",plain\r\n',
  );
  assert.deepEqual(parseCsv(serializeCsv([['a,b', 'x"y']])), [['a,b', 'x"y']]);
});

test('serializeCsv escapes formula-leading fields (CSV injection guard)', () => {
  assert.equal(
    serializeCsv([['=cmd', '+cmd', '-2+3+cmd', '@SUM(A1)', '\t=cmd', ' =cmd']]),
    "'=cmd,'+cmd,'-2+3+cmd,'@SUM(A1),'\t=cmd,' =cmd\r\n",
  );
});

test('serializeCsv leaves plain signed numbers untouched (qty round-trip)', () => {
  assert.equal(
    serializeCsv([['-45', '+120', '0', '-3.5', 'safe']]),
    '-45,+120,0,-3.5,safe\r\n',
  );
});

test('parseCsv rejects oversized input and rows beyond the caps', () => {
  assert.throws(
    () => parseCsv('x'.repeat(MAX_CSV_CHARS + 1)),
    /too large.*character limit/,
  );
  const tooManyRows = Array.from({ length: MAX_CSV_ROWS + 1 }, () => 'a').join('\n');
  assert.throws(() => parseCsv(tooManyRows), /too large.*row limit/);
});

test('stock-level wrappers surface oversized input as csv_parse_error', () => {
  const { errors } = parseItemsCsv('x'.repeat(MAX_CSV_CHARS + 1));
  assert.ok(errors.some((e) => e.code === 'csv_parse_error' && e.row === 1));
});

test('sha256Hex matches the published SHA-256 test vector for "abc"', async () => {
  assert.equal(
    await sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

test('parseItemsCsv maps columns by header name (any order)', () => {
  const text =
    'min_stock,unit,name_fr,name_ar,sku\n' +
    '50,sac,"Ciment CPJ-42,5",أسمنت,CIM-425\n' +
    ',kg,Acier,حديد,ACI-HA10\n';
  const { items, errors } = parseItemsCsv(text);
  assert.deepEqual(errors, []);
  assert.deepEqual(items, [
    { sku: 'CIM-425', nameAr: 'أسمنت', nameFr: 'Ciment CPJ-42,5', unit: 'sac', minStock: 50, category: null, shelfLifeDays: null, unitWeightKg: null, unitVolumeM3: null },
    { sku: 'ACI-HA10', nameAr: 'حديد', nameFr: 'Acier', unit: 'kg', minStock: null, category: null, shelfLifeDays: null, unitWeightKg: null, unitVolumeM3: null },
  ]);
});

test('parseItemsCsv collects ALL row errors with row numbers', () => {
  const text = [
    ITEMS_HEADER,
    'CIM-425,أسمنت,Ciment,sac,50',
    'CIM-425,أسمنت,Ciment,sac,10',
    ',حديد,Acier,kg,5',
    'ACI-HA10,,Acier,kg,5',
    'CAB-325,كابل,Cable,m,-3',
    'BOU-M12,براغي,Boulons,pièce,douze',
  ].join('\n');
  const { items, errors } = parseItemsCsv(text);
  assert.deepEqual(items.map((i) => i.sku), ['CIM-425']);
  assert.deepEqual(
    errors.map((e) => e.row),
    [3, 4, 5, 6, 7],
  );
  assert.ok(errors.some((e) => e.code === 'duplicate_sku' && e.row === 3));
});

test('parseItemsCsv reports a missing header column instead of throwing', () => {
  const { items, errors } = parseItemsCsv('sku,name_fr,unit\nCIM-425,Ciment,sac\n');
  assert.deepEqual(items, []);
  assert.ok(errors.some((e) => e.row === 1 && e.code === 'missing_column'));
});

test('stock-level wrappers return csv_parse_error for unterminated quotes', () => {
  const { errors } = parseItemsCsv(`${ITEMS_HEADER}\nCIM-425,"أسمنت,Ciment,sac,50`);
  assert.ok(errors.some((e) => e.code === 'csv_parse_error'));
});

test('planStockEventImport builds store-append-shaped events (dry run)', () => {
  const text = [
    EVENTS_HEADER,
    'CIM-425,receipt,+120,BON-101,S. Belkadi,2026-12-09T09:14:00+01:00,"Réception, quai 2"',
    'ACI-HA10,issue,-45,REQ-004,S. Belkadi,2026-12-09T09:22:00+01:00,',
  ].join('\n');
  const plan = planStockEventImport(text, {
    depotId: 'depot-blida',
    itemsBySku,
    originDeviceId: 'device-import',
  });
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.wouldImportCount, 2);
  assert.equal(plan.totalRows, 2);
  assert.deepEqual(plan.events[0], {
    originDeviceId: 'device-import',
    depotId: 'depot-blida',
    itemId: 'item-ciment',
    type: 'receipt',
    qtySigned: 120,
    refDoc: 'BON-101',
    actor: 'S. Belkadi',
    occurredAt: '2026-12-09T08:14:00.000Z',
    note: 'Réception, quai 2',
  });
  assert.equal(plan.events[1].qtySigned, -45);
  assert.equal(plan.events[1].note, '');
});

test('planStockEventImport accepts items as records and a Map', () => {
  const text = `${EVENTS_HEADER}\nCIM-425,receipt,5,BON-1,A,2026-12-09T08:00:00Z,`;
  const byMap = planStockEventImport(text, {
    depotId: 'd1',
    itemsBySku: new Map([['CIM-425', 'item-ciment']]),
  });
  assert.equal(byMap.events[0].itemId, 'item-ciment');
  const byItems = planStockEventImport(text, {
    depotId: 'd1',
    items: [{ id: 'item-ciment', sku: 'CIM-425' }],
  });
  assert.equal(byItems.events[0].itemId, 'item-ciment');
  assert.equal(byItems.events[0].originDeviceId, undefined);
});

test('planStockEventImport accumulates every row error and keeps valid rows', () => {
  const text = [
    EVENTS_HEADER,
    'INCONNU,receipt,10,BON-1,A,2026-12-09T08:00:00Z,x',
    'CIM-425,receipt,abc,BON-1,A,2026-12-09T08:00:00Z,x',
    'CIM-425,receipt,0,BON-1,A,2026-12-09T08:00:00Z,x',
    'CIM-425,receipt,-10,BON-1,A,2026-12-09T08:00:00Z,x',
    'CIM-425,issue,10,BON-1,A,2026-12-09T08:00:00Z,x',
    'CIM-425,receipt,10,BON-1,A,2026-13-01T08:00:00Z,x',
    'CIM-425,receipt,,BON-1,A,2026-12-09T08:00:00Z,x',
    'CIM-425,vol,10,BON-1,A,2026-12-09T08:00:00Z,x',
    'CIM-425,receipt,10,BON-1,A,2026-12-09T08:00:00Z,x',
  ].join('\n');
  const plan = planStockEventImport(text, { depotId: 'd1', itemsBySku });
  assert.deepEqual(
    plan.errors.map((e) => e.row),
    [2, 3, 4, 5, 6, 7, 8, 9],
  );
  assert.equal(plan.wouldImportCount, 1);
  assert.equal(plan.events.length, 1);
  assert.equal(plan.events[0].qtySigned, 10);
  assert.ok(plan.errors.some((e) => e.code === 'unknown_sku' && e.row === 2));
});

test('planStockEventImport rejects a tampered sign on a receipt row', () => {
  const valid = `${EVENTS_HEADER}\nCIM-425,receipt,120,BON-101,A,2026-12-09T08:00:00Z,`;
  const tampered = valid.replace(',120,', ',-120,');
  const plan = planStockEventImport(tampered, { depotId: 'd1', itemsBySku });
  assert.equal(plan.wouldImportCount, 0);
  assert.ok(plan.errors.some((e) => e.code === 'invalid_qty_sign'));
});

test('planStockEventImport reports wrong field counts per row', () => {
  const text = `${EVENTS_HEADER}\nCIM-425,receipt,10,BON-1\n`;
  const plan = planStockEventImport(text, { depotId: 'd1', itemsBySku });
  assert.equal(plan.wouldImportCount, 0);
  assert.ok(plan.errors.some((e) => e.row === 2 && e.code === 'wrong_field_count'));
});

const RECORDS = [
  {
    id: '01JTEST000000000000000B',
    originDeviceId: 'device-1',
    depotId: 'depot-blida',
    itemId: 'item-ciment',
    type: 'issue',
    qtySigned: -45,
    refDoc: 'REQ-004',
    actor: 'S. Belkadi',
    occurredAt: '2026-12-09T09:22:00+01:00',
    recordedAt: '2026-12-09T09:22:00+01:00',
    note: '',
    updatedAt: '2026-12-09T09:22:00+01:00',
  },
  {
    id: '01JTEST000000000000000A',
    originDeviceId: 'device-1',
    depotId: 'depot-blida',
    itemId: 'item-ciment',
    type: 'receipt',
    qtySigned: 120,
    refDoc: 'BON-101',
    actor: 'S. Belkadi',
    occurredAt: '2026-12-09T09:14:00+01:00',
    recordedAt: '2026-12-09T09:14:00+01:00',
    note: 'Réception, quai 2',
    updatedAt: '2026-12-09T09:14:00+01:00',
  },
];
const itemsById = new Map([
  ['item-ciment', { sku: 'CIM-425' }],
  ['item-acier', { sku: 'ACI-HA10' }],
]);

test('exportEventsCsv is stable regardless of input order', () => {
  const forward = exportEventsCsv(RECORDS, itemsById);
  const reversed = exportEventsCsv([...RECORDS].reverse(), itemsById);
  assert.equal(forward, reversed);
  const lines = forward.trim().split('\r\n');
  assert.equal(lines[0], `${EVENTS_HEADER},dest_depot_id`);
  assert.match(lines[1], /^CIM-425,receipt,120,BON-101,/);
  assert.match(lines[2], /^CIM-425,issue,-45,REQ-004,/);
});

test('exportEventsCsv fails loudly on an unknown itemId', () => {
  assert.throws(() => exportEventsCsv(RECORDS, new Map()), /item-ciment/);
});

test('export -> import round-trip reproduces identical canonical events', () => {
  const csv = exportEventsCsv(RECORDS, itemsById);
  const plan = planStockEventImport(csv, {
    depotId: 'depot-blida',
    itemsBySku: { 'CIM-425': 'item-ciment', 'ACI-HA10': 'item-acier' },
  });
  assert.deepEqual(plan.errors, []);
  const canonicalOf = (rows) =>
    rows.map((r) => ({
      sku: r.sku,
      type: r.type,
      qtySigned: r.qtySigned,
      refDoc: r.refDoc,
      actor: r.actor,
      occurredAt: new Date(r.occurredAt).toISOString(),
      note: r.note,
    }));
  const original = canonicalOf(
    RECORDS.map((r) => ({ ...r, sku: 'CIM-425' })).sort(
      (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt),
    ),
  );
  const reimported = canonicalOf(
    plan.events.map((e) => ({ ...e, sku: 'CIM-425' })),
  );
  assert.deepEqual(reimported, original);
});

test('exportItemsCsv -> parseItemsCsv round-trips, sorted by sku', () => {
  const items = [
    { id: 'i2', sku: 'CIM-425', nameAr: 'أسمنت', nameFr: 'Ciment, CPJ', unit: 'sac', minStock: 50 },
    { id: 'i1', sku: 'ACI-HA10', nameAr: 'حديد', nameFr: 'Acier', unit: 'kg' },
  ];
  const csv = exportItemsCsv(items);
  assert.match(csv.split('\r\n')[1], /^ACI-HA10,/);
  const parsed = parseItemsCsv(csv);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.items, [
    { sku: 'ACI-HA10', nameAr: 'حديد', nameFr: 'Acier', unit: 'kg', minStock: null, category: null, shelfLifeDays: null, unitWeightKg: null, unitVolumeM3: null },
    { sku: 'CIM-425', nameAr: 'أسمنت', nameFr: 'Ciment, CPJ', unit: 'sac', minStock: 50, category: null, shelfLifeDays: null, unitWeightKg: null, unitVolumeM3: null },
  ]);
});

test('backup create + verify round-trips; tampered event fails checksum', async () => {
  const backup = await createBackup(RECORDS, {
    deviceId: 'device-1',
    exportedAt: '2026-12-09T12:00:00Z',
  });
  assert.deepEqual(Object.keys(backup), ['events', 'exported_at', 'device_id', 'sha256']);
  assert.equal(backup.exported_at, '2026-12-09T12:00:00Z');
  assert.equal(backup.device_id, 'device-1');
  assert.match(backup.sha256, /^[0-9a-f]{64}$/);
  assert.equal(backup.sha256, await sha256Hex(canonicalEventsJson(RECORDS)));

  const ok = await verifyBackup(JSON.parse(JSON.stringify(backup)));
  assert.equal(ok.ok, true);
  assert.equal(ok.eventCount, 2);

  const tampered = JSON.parse(JSON.stringify(backup));
  tampered.events[0].qtySigned += 1;
  const bad = await verifyBackup(tampered);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.code === 'checksum_mismatch'));
});

test('verifyBackup rejects malformed shapes without throwing', async () => {
  assert.equal((await verifyBackup(null)).ok, false);
  assert.equal((await verifyBackup({ events: 'nope' })).ok, false);
  const badDate = await verifyBackup({
    events: [],
    exported_at: 'not-a-date',
    device_id: 'd',
    sha256: '0'.repeat(64),
  });
  assert.equal(badDate.ok, false);
});

test('sample fixtures parse and plan cleanly', () => {
  const root = new URL('../../../../../fixtures/samples/', import.meta.url);
  const itemsText = readFileSync(new URL('stock-items.csv', root), 'utf8');
  const eventsText = readFileSync(new URL('stock-events.csv', root), 'utf8');
  const { items, errors: itemErrors } = parseItemsCsv(itemsText);
  assert.deepEqual(itemErrors, []);
  assert.equal(items.length, 4);
  const plan = planStockEventImport(eventsText, {
    depotId: 'depot-sample',
    itemsBySku: Object.fromEntries(items.map((i) => [i.sku, `id-${i.sku}`])),
  });
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.wouldImportCount, 4);
});

test('items CSV carries optional category/shelf/weight/volume columns', () => {
  const text = [
    'sku,name_ar,name_fr,unit,min_stock,category,shelf_life_days,unit_weight_kg,unit_volume_m3',
    'CIM-425,أسمنت,Ciment,sac,50,lier,180,50,0.04',
    'ACI-HA10,حديد,Acier,kg,500,,0,abc,-1',
  ].join('\n');
  const { items, errors } = parseItemsCsv(text);
  assert.deepEqual(items, [
    { sku: 'CIM-425', nameAr: 'أسمنت', nameFr: 'Ciment', unit: 'sac', minStock: 50, category: 'lier', shelfLifeDays: 180, unitWeightKg: 50, unitVolumeM3: 0.04 },
  ]);
  assert.ok(errors.some((e) => e.code === 'invalid_shelf_life' && e.row === 3));
  assert.ok(errors.some((e) => e.code === 'invalid_weight' && e.row === 3));
  assert.ok(errors.some((e) => e.code === 'invalid_volume' && e.row === 3));
});

test('events CSV dest_depot_id: transfer requires distinct known dest, others forbid it', () => {
  const header = `${EVENTS_HEADER},dest_depot_id`;
  const ctx = {
    depotId: 'depot-blida',
    itemsBySku,
    depots: [
      { id: 'depot-blida', wilayaCode: '09', nameFr: 'Blida' },
      { id: 'depot-djelfa', wilayaCode: '17', nameFr: 'Djelfa' },
    ],
  };
  const ok = planStockEventImport(
    `${header}\nCIM-425,transfer,-10,TRF-1,A,2026-12-09T08:00:00Z,,depot-djelfa`,
    ctx,
  );
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.events[0].destDepotId, 'depot-djelfa');
  const byCode = planStockEventImport(
    `${header}\nCIM-425,transfer,-10,TRF-1,A,2026-12-09T08:00:00Z,,17`,
    ctx,
  );
  assert.equal(byCode.events[0].destDepotId, 'depot-djelfa');
  const missing = planStockEventImport(
    `${header}\nCIM-425,transfer,-10,TRF-1,A,2026-12-09T08:00:00Z,,`,
    ctx,
  );
  assert.ok(missing.errors.some((e) => e.code === 'dest_required'));
  const same = planStockEventImport(
    `${header}\nCIM-425,transfer,-10,TRF-1,A,2026-12-09T08:00:00Z,,depot-blida`,
    ctx,
  );
  assert.ok(same.errors.some((e) => e.code === 'dest_same'));
  const unknown = planStockEventImport(
    `${header}\nCIM-425,transfer,-10,TRF-1,A,2026-12-09T08:00:00Z,,nowhere`,
    ctx,
  );
  assert.ok(unknown.errors.some((e) => e.code === 'unknown_dest_depot'));
  const forbidden = planStockEventImport(
    `${header}\nCIM-425,receipt,10,BON-1,A,2026-12-09T08:00:00Z,,depot-djelfa`,
    ctx,
  );
  assert.ok(forbidden.errors.some((e) => e.code === 'dest_forbidden'));
  const exported = exportEventsCsv(
    [{ ...RECORDS[0], destDepotId: 'depot-djelfa' }],
    itemsById,
  );
  assert.match(exported, /depot-djelfa\r\n$/);
});
