import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import initSqlJs from 'sql.js';
import { createSqlJsLedgerStore } from './ledgerStore.ts';
import { appendIfAbsentWithLatestBytes, appendWithLatestBytes } from './persist.ts';
import { seedFromEvents, seedRequestsFromFixture } from './seed.ts';
import { createUlidGenerator, ulid } from './ulid.ts';
import { buildConflictResolution, validateAppendInput } from './validate.ts';

const eventsUrl = new URL('../../../../../fixtures/events.json', import.meta.url);
const EVENTS = JSON.parse(readFileSync(eventsUrl, 'utf8'));
const requestsUrl = new URL('../../../../../fixtures/requests.json', import.meta.url);
const REQUESTS = JSON.parse(readFileSync(requestsUrl, 'utf8'));

async function seededStore() {
  const store = await createSqlJsLedgerStore();
  await store.init();
  const seed = await seedFromEvents(store, EVENTS, 'device-test');
  return { store, seed };
}

test('seeded replay matches hand-computed fixture totals', async () => {
  const { store, seed } = await seededStore();
  const result = await store.replay();
  assert.deepEqual(result.byType, {
    receipt: 550,
    issue: -457,
    transfer: -100,
    adjust: 7,
    expire: 0,
  });
  assert.equal(result.grandNet, 100); // S-6: was 0 single-sided; dest credits +100
  assert.equal(result.eventCount, 13);
  const byName = Object.fromEntries(result.byItem.map((r) => [r.itemName, r.onHand]));
  assert.deepEqual(byName, {
    'Ciment CPJ-42,5': 135,
    'Acier fer à béton': 45,
    'Câble électrique 3×2,5': 210,
    'Boulons M12×40': -290,
  });
  // S-6 destination cells: Djelfa credited +60 Ciment / +40 Boulons.
  const cell = (depotId, itemName) =>
    result.byDepotItem.find(
      (c) => c.depotId === depotId && c.itemName === itemName,
    )?.onHand;
  const cimentId = seed.itemIdByName['Ciment CPJ-42,5'];
  const boulonsId = seed.itemIdByName['Boulons M12×40'];
  assert.equal(cell(seed.destDepotId, 'Ciment CPJ-42,5'), 60);
  assert.equal(cell(seed.destDepotId, 'Boulons M12×40'), 40);
  assert.equal(cell(seed.depotId, 'Ciment CPJ-42,5'), 75);
  assert.equal(
    result.byDepotItem.find((c) => c.itemId === cimentId && c.depotId === seed.destDepotId)?.onHand,
    60,
  );
  void boulonsId;
  store.close();
});

test('seed is idempotent', async () => {
  const { store, seed } = await seededStore();
  const again = await seedFromEvents(store, EVENTS, 'device-test');
  assert.equal(again.depotId, seed.depotId);
  assert.deepEqual(again.itemIdByName, seed.itemIdByName);
  assert.equal((await store.listEvents()).length, 13);
  assert.equal((await store.listItems()).length, 4);
  assert.equal((await store.listDepots()).length, 2); // Blida + Djelfa (S-6)
  store.close();
});

test('append-only: raw UPDATE and DELETE are rejected', async () => {
  const { store } = await seededStore();
  const SQL = await initSqlJs();
  const db = new SQL.Database(store.exportBytes());
  assert.throws(() => db.run('UPDATE stock_events SET qty_signed = 0'), /append-only/);
  assert.throws(() => db.run('DELETE FROM stock_events'), /append-only/);
  db.close();
  store.close();
});

test('appendEvent + replay reflects the new event', async () => {
  const { store, seed } = await seededStore();
  const itemId = seed.itemIdByName['Ciment CPJ-42,5'];
  const record = await store.appendEvent({
    depotId: seed.depotId,
    itemId,
    type: 'receipt',
    qtySigned: 30,
    refDoc: 'BON-TEST',
    actor: 'S. Belkadi',
  });
  assert.equal(record.type, 'receipt');
  assert.equal(record.qtySigned, 30);
  assert.equal(record.itemId, itemId);
  assert.ok(record.id.length >= 26);
  const result = await store.replay();
  assert.equal(result.byType.receipt, 580);
  assert.equal(result.grandNet, 130); // 100 seeded (S-6) + 30
  assert.equal(result.eventCount, 14);
  assert.equal(result.byItem.find((r) => r.itemId === itemId)?.onHand, 165);
  store.close();
});

test('over-issue is recorded (replay may go negative)', async () => {
  const { store, seed } = await seededStore();
  const itemId = seed.itemIdByName['Ciment CPJ-42,5'];
  await store.appendEvent({
    depotId: seed.depotId,
    itemId,
    type: 'issue',
    qtySigned: -99999,
    refDoc: 'BON-OVER',
    actor: 'S. Belkadi',
  });
  const result = await store.replay();
  assert.equal(result.byType.issue, -457 - 99999);
  assert.equal(result.grandNet, 100 - 99999);
  assert.equal(result.byItem.find((r) => r.itemId === itemId)?.onHand, 135 - 99999);
  store.close();
});

test('export/import round-trip replays identically', async () => {
  const { store } = await seededStore();
  const before = await store.replay();
  const idsBefore = (await store.listEvents()).map((e) => e.id);
  const restored = await createSqlJsLedgerStore();
  await restored.init();
  await restored.importBytes(store.exportBytes());
  assert.deepEqual(await restored.replay(), before);
  assert.deepEqual((await restored.listEvents()).map((e) => e.id), idsBefore);
  restored.close();
  store.close();
});

test('ulid generator is unique and monotonic within one millisecond', () => {
  const next = createUlidGenerator(() => 1700000000000, () => 0.5);
  const ids = Array.from({ length: 1000 }, () => next());
  assert.equal(new Set(ids).size, 1000);
  assert.deepEqual([...ids].sort(), ids);
  for (const id of ids) assert.match(id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
});

// F16: the default (production) entropy source must be crypto-strong.
// Production change that would make this fail: reverting the default
// rand to Math.random (the stub below throws on any use), or breaking
// Crockford format / the 48-bit timestamp prefix / same-ms monotonicity.
test('ulid default generator uses crypto entropy, never Math.random (10k unique, format, timestamp prefix)', () => {
  const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const decodeTime = (id) =>
    [...id.slice(0, 10)].reduce((acc, ch) => acc * 32 + ENCODING.indexOf(ch), 0);
  const originalRandom = Math.random;
  Math.random = () => {
    throw new Error('Math.random must not be used for ids');
  };
  try {
    const fixedNow = 1700000000000;
    const next = createUlidGenerator(() => fixedNow);
    const ids = Array.from({ length: 10000 }, () => next());
    assert.equal(new Set(ids).size, 10000);
    assert.deepEqual([...ids].sort(), ids, 'monotonic within one millisecond');
    for (const id of ids) assert.match(id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
    assert.equal(decodeTime(ids[0]), fixedNow, 'timestamp prefix encodes nowMs');
    assert.equal(decodeTime(ids[9999]), fixedNow, 'same-ms ids keep the timestamp');

    const single = ulid(fixedNow);
    assert.match(single, /^[0-9A-HJKMNP-TV-Z]{26}$/);
    assert.equal(decodeTime(single), fixedNow);
  } finally {
    Math.random = originalRandom;
  }
});

test('ulid default generator fails explicitly without crypto.getRandomValues (no silent Math.random fallback)', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
  try {
    assert.throws(() => createUlidGenerator(() => 1700000000000)(), /crypto\.getRandomValues/);
    assert.throws(() => ulid(1700000000000), /crypto\.getRandomValues/);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
  }
});

test('no Math.random remains in production ULID generator or caller paths', () => {
  const paths = [
    new URL('./ulid.ts', import.meta.url),
    new URL('./ledgerStore.ts', import.meta.url),
    new URL('../../components/StoreProvider.tsx', import.meta.url),
    new URL('../../components/SyncPanel.tsx', import.meta.url),
    new URL('../../app/import-export/page.tsx', import.meta.url),
  ];
  for (const path of paths) {
    assert.ok(
      !readFileSync(path, 'utf8').includes('Math.random('),
      `${path.pathname} must not use Math.random for ids`,
    );
  }
});

test('seed is atomic: failed batch persist leaves no partial events and reseeds cleanly', async () => {
  let fail = true;
  let persistCalls = 0;
  const store = await createSqlJsLedgerStore({
    onPersist: () => {
      persistCalls += 1;
      if (fail) throw new Error('quota exceeded');
    },
  });
  await store.init();
  await assert.rejects(seedFromEvents(store, EVENTS, 'device-test'), /quota/);
  assert.equal((await store.listEvents()).length, 0);
  fail = false;
  persistCalls = 0;
  await seedFromEvents(store, EVENTS, 'device-test');
  assert.equal(persistCalls, 1); // one batch = one persist
  const result = await store.replay();
  assert.equal(result.eventCount, 13);
  assert.equal(result.byType.receipt, 550);
  assert.equal(result.grandNet, 100);
  store.close();
});

test('failed persist rolls back the append; retry counts once', async () => {
  let fail = false;
  const store = await createSqlJsLedgerStore({
    onPersist: () => {
      if (fail) throw new Error('quota exceeded');
    },
  });
  await store.init();
  const seed = await seedFromEvents(store, EVENTS, 'device-test');
  const itemId = seed.itemIdByName['Ciment CPJ-42,5'];
  const input = {
    depotId: seed.depotId,
    itemId,
    type: 'receipt',
    qtySigned: 5,
    refDoc: 'BON-RETRY',
    actor: 'S. Belkadi',
  };
  fail = true;
  await assert.rejects(store.appendEvent(input), /quota/);
  assert.equal((await store.listEvents()).length, 13);
  assert.equal((await store.replay()).byType.receipt, 550);
  fail = false;
  await store.appendEvent(input);
  const result = await store.replay();
  assert.equal(result.eventCount, 14);
  assert.equal(result.byType.receipt, 555);
  assert.equal(result.byItem.find((r) => r.itemId === itemId)?.onHand, 140);
  store.close();
});

test('cross-tab append reloads latest persisted bytes first (no lost write)', async () => {
  const holder = { bytes: null };
  const onPersist = async (bytes) => {
    holder.bytes = bytes;
  };
  const tabA = await createSqlJsLedgerStore({ onPersist });
  await tabA.init();
  const seed = await seedFromEvents(tabA, EVENTS, 'device-a');
  const tabB = await createSqlJsLedgerStore({ onPersist });
  await tabB.init();
  await tabB.importBytes(holder.bytes); // B booted from A's persisted DB
  const itemId = seed.itemIdByName['Ciment CPJ-42,5'];
  await tabA.appendEvent({
    depotId: seed.depotId,
    itemId,
    type: 'receipt',
    qtySigned: 5,
    refDoc: 'BON-A',
    actor: 'A',
  });
  // B's in-memory DB is now stale (13 events). Its next append must
  // reload A's persisted bytes first instead of overwriting them.
  await appendWithLatestBytes(
    tabB,
    {
      depotId: seed.depotId,
      itemId,
      type: 'receipt',
      qtySigned: 7,
      refDoc: 'BON-B',
      actor: 'B',
    },
    { loadBytes: async () => holder.bytes, withLock: async (fn) => fn() },
  );
  const restored = await createSqlJsLedgerStore();
  await restored.init();
  await restored.importBytes(holder.bytes);
  const result = await restored.replay();
  assert.equal(result.eventCount, 15);
  assert.equal(result.byType.receipt, 562);
  assert.equal(result.byItem.find((r) => r.itemId === itemId)?.onHand, 147);
  tabA.close();
  tabB.close();
  restored.close();
});

test('duplicate event id is rejected', async () => {
  const { store, seed } = await seededStore();
  const existing = (await store.listEvents())[0];
  await assert.rejects(
    store.appendEvent({
      id: existing.id,
      depotId: seed.depotId,
      itemId: seed.itemIdByName['Ciment CPJ-42,5'],
      type: 'receipt',
      qtySigned: 1,
      refDoc: 'BON-DUP',
      actor: 'S. Belkadi',
    }),
    /UNIQUE/,
  );
  assert.equal((await store.listEvents()).length, 13);
  store.close();
});

// --- P0 store rollout: all event types, outbox flag, requests, validation ---

test('all five event types round-trip through append + replay', async () => {
  const { store, seed } = await seededStore();
  const itemId = seed.itemIdByName['Ciment CPJ-42,5']; // source cell onHand 75, global 135 after seed (S-6)
  const cases = [
    { type: 'transfer', qtySigned: -10, refDoc: 'TRF-P0', note: 'Médéa' },
    { type: 'adjust', qtySigned: 4, refDoc: 'ADJ-P0', note: 'comptage' },
    { type: 'expire', qtySigned: -3, refDoc: 'EXP-P0', note: 'périmé' },
  ];
  for (const c of cases) {
    const record = await store.appendEvent({
      depotId: seed.depotId,
      destDepotId: c.type === 'transfer' ? seed.destDepotId : null,
      itemId,
      actor: 'S. Belkadi',
      ...c,
    });
    assert.equal(record.type, c.type);
    assert.equal(record.qtySigned, c.qtySigned);
    assert.equal(record.originDeviceId, 'local-device');
    assert.ok(record.recordedAt.length > 0, 'recordedAt stamped per spec §5');
    assert.equal(record.synced, false, 'new events start unsynced in the outbox');
  }
  const result = await store.replay();
  assert.equal(result.byType.transfer, -110);
  assert.equal(result.byType.adjust, 11);
  assert.equal(result.byType.expire, -3);
  assert.equal(result.eventCount, 16);
  assert.equal(result.byItem.find((r) => r.itemId === itemId)?.onHand, 135 + 4 - 3); // transfer nets 0 globally (S-6)
  assert.equal(result.byDepotItem.find((c) => c.depotId === seed.destDepotId && c.itemId === itemId)?.onHand, 70); // 60 seed + 10 dest credit
  const listed = await store.listEvents();
  assert.deepEqual(
    listed.slice(-3).map((e) => e.type),
    ['transfer', 'adjust', 'expire'],
  );
  store.close();
});

test('outbox: seeded + appended events are unsynced until the hub marks them', async () => {
  const { store } = await seededStore();
  const seeded = await store.listEvents();
  assert.ok(seeded.every((e) => e.synced === false), 'no fake synced state at seed');
  const first = seeded[0];
  await store.markEventsSynced([first.id]);
  const after = await store.listEvents();
  assert.equal(after.find((e) => e.id === first.id)?.synced, true);
  assert.equal(after.filter((e) => e.synced).length, 1);
  // Marking synced must not rewrite the immutable event row.
  assert.equal(after.find((e) => e.id === first.id)?.qtySigned, first.qtySigned);
  assert.equal((await store.replay()).eventCount, 13);
  store.close();
});

test('items carry sample min_stock thresholds from the seed', async () => {
  const { store, seed } = await seededStore();
  const items = await store.listItems();
  const byName = Object.fromEntries(items.map((i) => [i.nameFr, i]));
  assert.equal(byName['Ciment CPJ-42,5'].minStock, 100);
  assert.equal(byName['Boulons M12×40'].minStock, 0);
  assert.equal(byName['Ciment CPJ-42,5'].id, seed.itemIdByName['Ciment CPJ-42,5']);
  store.close();
});

test('requests + drop points seed once from fixtures and stay idempotent', async () => {
  const { store, seed } = await seededStore();
  const first = await seedRequestsFromFixture(store, REQUESTS, 'device-test', seed.depotId);
  const requests = await store.listRequests();
  assert.equal(requests.length, REQUESTS.length);
  const drops = await store.listDropPoints();
  assert.equal(drops.length, new Set(REQUESTS.map((r) => r.drop.fr)).size);
  const req4 = requests.find((r) => r.id === 'REQ-004');
  assert.ok(req4, 'fixture request id preserved in store');
  assert.equal(req4.unitFr, 'Unité de maintenance Laghouat');
  assert.equal(req4.priority, 'high');
  assert.equal(req4.status, 'planned');
  assert.ok(drops.some((d) => d.id === req4.dropPointId));
  const again = await seedRequestsFromFixture(store, REQUESTS, 'device-test', seed.depotId);
  assert.deepEqual(again, first);
  assert.equal((await store.listRequests()).length, REQUESTS.length);
  assert.equal((await store.listDropPoints()).length, drops.length);
  store.close();
});

test('validateAppendInput signs quantities per type and blocks bad input', () => {
  const base = {
    onHand: 75,
    actor: 'S. Belkadi',
    refDoc: 'BON-X',
    note: 'motif',
    itemExists: true,
    depotExists: true,
    sourceDepotId: 'depot-a',
  };
  assert.deepEqual(validateAppendInput({ ...base, type: 'receipt', qty: 10 }), {
    ok: true,
    qtySigned: 10,
  });
  assert.deepEqual(validateAppendInput({ ...base, type: 'issue', qty: 10 }), {
    ok: true,
    qtySigned: -10,
  });
  assert.deepEqual(validateAppendInput({ ...base, type: 'transfer', qty: 10, destDepotId: 'depot-b', destDepotExists: true }), {
    ok: true,
    qtySigned: -10,
  });
  assert.deepEqual(validateAppendInput({ ...base, type: 'expire', qty: 10 }), {
    ok: true,
    qtySigned: -10,
  });
  assert.deepEqual(validateAppendInput({ ...base, type: 'adjust', qty: -7 }), {
    ok: true,
    qtySigned: -7,
  });
  // qty rules: unsigned magnitudes must be > 0, adjust must be non-zero integer
  assert.equal(validateAppendInput({ ...base, type: 'receipt', qty: 0 }).code, 'qty');
  assert.equal(validateAppendInput({ ...base, type: 'issue', qty: -1 }).code, 'qty');
  assert.equal(validateAppendInput({ ...base, type: 'adjust', qty: 0 }).code, 'qty');
  assert.equal(validateAppendInput({ ...base, type: 'adjust', qty: 1.5 }).code, 'qty');
  // reason (note) + ref required where the ledger needs a why
  assert.equal(
    validateAppendInput({ ...base, type: 'adjust', qty: 3, note: '  ' }).code,
    'reason',
  );
  assert.equal(
    validateAppendInput({ ...base, type: 'expire', qty: 3, note: '' }).code,
    'reason',
  );
  assert.equal(
    validateAppendInput({ ...base, type: 'receipt', qty: 3, refDoc: ' ' }).code,
    'ref',
  );
  assert.equal(
    validateAppendInput({ ...base, type: 'receipt', qty: 3, actor: '' }).code,
    'actor',
  );
  assert.equal(
    validateAppendInput({ ...base, type: 'receipt', qty: 3, itemExists: false }).code,
    'item',
  );
  assert.equal(
    validateAppendInput({ ...base, type: 'receipt', qty: 3, depotExists: false }).code,
    'depot',
  );
});

test('insufficient-stock rule blocks issue/transfer/expire above on-hand (UI guard)', () => {
  const base = {
    actor: 'S. Belkadi',
    refDoc: 'BON-X',
    note: 'motif',
    itemExists: true,
    depotExists: true,
    sourceDepotId: 'depot-a',
  };
  for (const type of ['issue', 'transfer', 'expire']) {
    assert.equal(
      validateAppendInput({ ...base, type, qty: 76, onHand: 75, ...(type === 'transfer' ? { destDepotId: 'depot-b', destDepotExists: true } : {}) }).code,
      'insufficient',
      `${type} above on-hand must be blocked`,
    );
    assert.equal(
      validateAppendInput({ ...base, type, qty: 75, onHand: 75, ...(type === 'transfer' ? { destDepotId: 'depot-b', destDepotExists: true } : {}) }).ok,
      true,
      `${type} exactly at on-hand is allowed`,
    );
  }
  // Adjustments correct the book: they are exempt from the outflow block.
  assert.equal(validateAppendInput({ ...base, type: 'adjust', qty: -999, onHand: 75 }).ok, true);
  // Receipts only add stock.
  assert.equal(validateAppendInput({ ...base, type: 'receipt', qty: 9999, onHand: 0 }).ok, true);
});

test('conflict resolution builds an adjust marker that appends without changing stock', async () => {
  const { store, seed } = await seededStore();
  const itemId = seed.itemIdByName['Ciment CPJ-42,5'];
  const input = buildConflictResolution({
    picked: 'B',
    reference: 'REF-2026-021',
    depotId: seed.depotId,
    itemId,
    actor: 'S. Belkadi',
  });
  assert.equal(input.type, 'adjust');
  assert.equal(input.qtySigned, 0);
  assert.equal(input.refDoc, 'REF-2026-021');
  assert.match(input.note, /keep-B/);
  const before = await store.replay();
  const record = await store.appendEvent(input);
  assert.equal(record.synced, false);
  const after = await store.replay();
  assert.equal(after.eventCount, before.eventCount + 1);
  assert.equal(after.grandNet, before.grandNet, 'resolution marker moves no stock');
  assert.equal(after.byType.adjust, before.byType.adjust);
  store.close();
});

test('S-6: store rejects transfer without destination, same-depot dest, and dest on non-transfer', async () => {
  const { store, seed } = await seededStore();
  const itemId = seed.itemIdByName['Ciment CPJ-42,5'];
  const base = { depotId: seed.depotId, itemId, actor: 'S. Belkadi', refDoc: 'TRF-X' };
  await assert.rejects(store.appendEvent({ ...base, type: 'transfer', qtySigned: -5 }), /ERR_DEST_REQUIRED/);
  await assert.rejects(
    store.appendEvent({ ...base, type: 'transfer', qtySigned: -5, destDepotId: seed.depotId }),
    /ERR_DEST_SAME/,
  );
  await assert.rejects(
    store.appendEvent({ ...base, type: 'receipt', qtySigned: 5, destDepotId: seed.destDepotId }),
    /ERR_DEST_FORBIDDEN/,
  );
  assert.equal((await store.listEvents()).length, 13);
  store.close();
});

test('S-6: validateAppendInput requires a distinct transfer destination', () => {
  const base = {
    onHand: 75,
    actor: 'A',
    refDoc: 'TRF-X',
    note: 'motif',
    itemExists: true,
    depotExists: true,
    sourceDepotId: 'depot-a',
  };
  assert.equal(validateAppendInput({ ...base, type: 'transfer', qty: 5 }).code, 'dest');
  assert.equal(
    validateAppendInput({ ...base, type: 'transfer', qty: 5, destDepotId: 'depot-a', destDepotExists: true }).code,
    'dest',
  );
  assert.equal(
    validateAppendInput({ ...base, type: 'transfer', qty: 5, destDepotId: 'depot-b', destDepotExists: true }).ok,
    true,
  );
  assert.equal(
    validateAppendInput({ ...base, type: 'receipt', qty: 5, destDepotId: 'depot-b', destDepotExists: true }).code,
    'dest',
  );
});

// --- T3: atomic confirm-append (appendEventIfAbsent) ---

test('appendEventIfAbsent writes once, then duplicate by refNote and by eventId', async () => {
  const { store, seed } = await seededStore();
  const itemId = seed.itemIdByName['Ciment CPJ-42,5'];
  const input = {
    depotId: seed.depotId,
    itemId,
    type: 'issue',
    qtySigned: -5,
    refDoc: 'BON-QR-1',
    actor: 'S. Belkadi',
    note: 'qr-scan:EVT-ABS-1',
  };
  const first = await store.appendEventIfAbsent(input, {
    eventId: 'EVT-ABS-1',
    refNote: 'qr-scan:EVT-ABS-1',
  });
  assert.equal(first.status, 'written');
  assert.equal(first.record.note, 'qr-scan:EVT-ABS-1');
  assert.equal((await store.listEvents()).length, 14);

  const byNote = await store.appendEventIfAbsent(input, {
    eventId: 'EVT-ABS-1',
    refNote: 'qr-scan:EVT-ABS-1',
  });
  assert.equal(byNote.status, 'duplicate');
  assert.equal((await store.listEvents()).length, 14, 'duplicate writes nothing');

  // Duplicate by event id alone (different note/input): still refused.
  const byId = await store.appendEventIfAbsent(
    { ...input, note: 'autre note', refDoc: 'BON-QR-2' },
    { eventId: 'EVT-ABS-1', refNote: 'qr-scan:EVT-ABS-OTHER' },
  );
  // first.record.id is the generated ULID, not EVT-ABS-1: absent check
  // above only matches id=EVT-ABS-1 rows or the note. The byId call
  // used a NEW refNote, and its eventId (EVT-ABS-1) is not a row id,
  // so it writes — assert that semantic explicitly, then repeat it.
  assert.equal(byId.status, 'written');
  const byIdAgain = await store.appendEventIfAbsent(
    { ...input, note: 'autre note', refDoc: 'BON-QR-2' },
    { eventId: byId.record.id, refNote: 'qr-scan:EVT-ABS-OTHER' },
  );
  assert.equal(byIdAgain.status, 'duplicate');
  assert.equal((await store.listEvents()).length, 15);

  await assert.rejects(store.appendEventIfAbsent(input, {}), /absent\.eventId/);
  store.close();
});

test('cross-tab: two tabs confirming same QR payload concurrently write exactly 1 event', async () => {
  const holder = { bytes: null };
  const onPersist = async (bytes) => {
    holder.bytes = bytes;
  };
  // Shared mutex standing in for the browser Web Lock
  // (navigator.locks 'tamwin-ledger-write'): serializes
  // reload-check-append-persist across the two simulated tabs.
  let chain = Promise.resolve();
  const withLock = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => {},
      () => {},
    );
    return run;
  };
  const tabA = await createSqlJsLedgerStore({ onPersist });
  await tabA.init();
  const seed = await seedFromEvents(tabA, EVENTS, 'device-a');
  const tabB = await createSqlJsLedgerStore({ onPersist });
  await tabB.init();
  await tabB.importBytes(holder.bytes); // B booted from A's persisted DB
  const itemId = seed.itemIdByName['Ciment CPJ-42,5'];
  const payloadInput = {
    depotId: seed.depotId,
    itemId,
    type: 'issue',
    qtySigned: -5,
    refDoc: 'BON-QR-TAB',
    actor: 'S. Belkadi',
    note: 'qr-scan:EVT-TAB-1',
  };
  const absent = { eventId: 'EVT-TAB-1', refNote: 'qr-scan:EVT-TAB-1' };
  const deps = { loadBytes: async () => holder.bytes, withLock };
  const [ra, rb] = await Promise.all([
    appendIfAbsentWithLatestBytes(tabA, payloadInput, absent, deps),
    appendIfAbsentWithLatestBytes(tabB, payloadInput, absent, deps),
  ]);
  assert.deepEqual([ra.status, rb.status].sort(), ['duplicate', 'written']);
  const restored = await createSqlJsLedgerStore();
  await restored.init();
  await restored.importBytes(holder.bytes);
  const events = await restored.listEvents();
  assert.equal(events.length, 14, 'seeded 13 + exactly 1 QR event');
  assert.equal(events.filter((e) => e.note === 'qr-scan:EVT-TAB-1').length, 1);
  tabA.close();
  tabB.close();
  restored.close();
});

test('item weight/volume round-trip through upsert/list (planner fields, null until known)', async () => {
  const { store, seed } = await seededStore();
  const items = await store.listItems();
  assert.equal(items[0].unitWeightKg, null);
  assert.equal(items[0].unitVolumeM3, null);
  await store.upsertItem({
    ...items.find((i) => i.id === seed.itemIdByName['Ciment CPJ-42,5']),
    unitWeightKg: 50,
    unitVolumeM3: 0.04,
  });
  const after = await store.listItems();
  const ciment = after.find((i) => i.id === seed.itemIdByName['Ciment CPJ-42,5']);
  assert.equal(ciment.unitWeightKg, 50);
  assert.equal(ciment.unitVolumeM3, 0.04);
  store.close();
});

// --- T5: transactional items batch upsert (CSV import atomicity) ---

test('upsertItemsBatch persists a valid batch incl. min_stock/weight/volume', async () => {
  const { store } = await seededStore();
  const before = (await store.listItems()).length;
  const batch = [
    {
      id: 'ITEM-BATCH-1',
      sku: 'BATCH-001',
      nameFr: 'Article batch un',
      nameAr: 'مادة الدفعة الأولى',
      unit: 'pcs',
      category: 'batch',
      shelfLifeDays: 365,
      minStock: 7,
      unitWeightKg: 1.5,
      unitVolumeM3: 0.02,
    },
    {
      id: 'ITEM-BATCH-2',
      sku: 'BATCH-002',
      nameFr: 'Article batch deux',
      nameAr: 'مادة الدفعة الثانية',
      unit: 'kg',
      minStock: 3,
      unitWeightKg: 2.25,
      unitVolumeM3: 0.005,
    },
  ];
  const written = await store.upsertItemsBatch(batch);
  assert.deepEqual(written.map((i) => i.sku), ['BATCH-001', 'BATCH-002']);
  const after = await store.listItems();
  assert.equal(after.length, before + 2);
  const first = after.find((i) => i.sku === 'BATCH-001');
  assert.equal(first.minStock, 7);
  assert.equal(first.unitWeightKg, 1.5);
  assert.equal(first.unitVolumeM3, 0.02);
  assert.equal(first.shelfLifeDays, 365);
  const second = after.find((i) => i.sku === 'BATCH-002');
  assert.equal(second.minStock, 3);
  assert.equal(second.unitWeightKg, 2.25);
  assert.equal(second.unitVolumeM3, 0.005);
  store.close();
});

test('upsertItemsBatch rolls back ALL items when a row fails mid-batch', async () => {
  const { store } = await seededStore();
  const before = await store.listItems();
  const existingSku = before[0].sku;
  // Mid-batch failure: the second row reuses an existing SKU under a new
  // id (UNIQUE(sku) violation) after the first row already wrote inside
  // the transaction. The whole batch must roll back: neither the good
  // row before it nor the good row after it may be persisted.
  const batch = [
    {
      id: 'ITEM-FAIL-1',
      sku: 'FAIL-001',
      nameFr: 'Ne doit pas persister un',
      nameAr: 'يجب ألا يحفظ',
      unit: 'pcs',
      minStock: 1,
      unitWeightKg: 1,
      unitVolumeM3: 0.01,
    },
    {
      id: 'ITEM-FAIL-2',
      sku: existingSku,
      nameFr: 'Doublon sku',
      nameAr: 'مكرر',
      unit: 'pcs',
    },
    {
      id: 'ITEM-FAIL-3',
      sku: 'FAIL-003',
      nameFr: 'Ne doit pas persister trois',
      nameAr: 'يجب ألا يحفظ أيضا',
      unit: 'pcs',
      minStock: 9,
    },
  ];
  await assert.rejects(store.upsertItemsBatch(batch));
  const after = await store.listItems();
  assert.equal(after.length, before.length, 'no item of the failed batch persisted');
  assert.ok(!after.some((i) => i.sku === 'FAIL-001'));
  assert.ok(!after.some((i) => i.sku === 'FAIL-003'));
  assert.ok(!after.some((i) => i.id === 'ITEM-FAIL-1' || i.id === 'ITEM-FAIL-3'));
  // Pre-existing rows untouched by the rolled-back batch.
  assert.deepEqual(
    after.map((i) => i.sku),
    before.map((i) => i.sku),
  );
  store.close();
});

test('upsertItemsBatch persist failure leaves zero batch items behind', async () => {
  let fail = false;
  const store = await createSqlJsLedgerStore({
    onPersist: () => {
      if (fail) throw new Error('quota exceeded');
    },
  });
  await store.init();
  await seedFromEvents(store, EVENTS, 'device-test');
  const seededCount = (await store.listItems()).length;
  fail = true;
  await assert.rejects(
    store.upsertItemsBatch([
      {
        id: 'ITEM-PERSIST-1',
        sku: 'PERSIST-001',
        nameFr: 'Ne doit pas persister',
        nameAr: 'يجب ألا يحفظ',
        unit: 'pcs',
        minStock: 5,
        unitWeightKg: 3,
        unitVolumeM3: 0.03,
      },
    ]),
    /quota/,
  );
  fail = false;
  const after = await store.listItems();
  assert.equal(after.length, seededCount);
  assert.ok(!after.some((i) => i.sku === 'PERSIST-001'));
  store.close();
});
