import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import initSqlJs from 'sql.js';
import { createSqlJsLedgerStore } from './ledgerStore.ts';
import { appendWithLatestBytes } from './persist.ts';
import { seedFromEvents, seedRequestsFromFixture } from './seed.ts';
import { createUlidGenerator } from './ulid.ts';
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
  const { store } = await seededStore();
  const result = await store.replay();
  assert.deepEqual(result.byType, {
    receipt: 550,
    issue: -457,
    transfer: -100,
    adjust: 7,
    expire: 0,
  });
  assert.equal(result.grandNet, 0);
  assert.equal(result.eventCount, 13);
  const byName = Object.fromEntries(result.byItem.map((r) => [r.itemName, r.onHand]));
  assert.deepEqual(byName, {
    'Ciment CPJ-42,5': 75,
    'Acier fer à béton': 45,
    'Câble électrique 3×2,5': 210,
    'Boulons M12×40': -330,
  });
  store.close();
});

test('seed is idempotent', async () => {
  const { store, seed } = await seededStore();
  const again = await seedFromEvents(store, EVENTS, 'device-test');
  assert.equal(again.depotId, seed.depotId);
  assert.deepEqual(again.itemIdByName, seed.itemIdByName);
  assert.equal((await store.listEvents()).length, 13);
  assert.equal((await store.listItems()).length, 4);
  assert.equal((await store.listDepots()).length, 1);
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
  assert.equal(result.grandNet, 30);
  assert.equal(result.eventCount, 14);
  assert.equal(result.byItem.find((r) => r.itemId === itemId)?.onHand, 105);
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
  assert.equal(result.grandNet, -99999);
  assert.equal(result.byItem.find((r) => r.itemId === itemId)?.onHand, 75 - 99999);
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
  assert.equal(result.grandNet, 0);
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
  assert.equal(result.byItem.find((r) => r.itemId === itemId)?.onHand, 80);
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
  assert.equal(result.byItem.find((r) => r.itemId === itemId)?.onHand, 87);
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
  const itemId = seed.itemIdByName['Ciment CPJ-42,5']; // onHand 75 after seed
  const cases = [
    { type: 'transfer', qtySigned: -10, refDoc: 'TRF-P0', note: 'Médéa' },
    { type: 'adjust', qtySigned: 4, refDoc: 'ADJ-P0', note: 'comptage' },
    { type: 'expire', qtySigned: -3, refDoc: 'EXP-P0', note: 'périmé' },
  ];
  for (const c of cases) {
    const record = await store.appendEvent({
      depotId: seed.depotId,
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
  assert.equal(result.byItem.find((r) => r.itemId === itemId)?.onHand, 75 - 10 + 4 - 3);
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
  };
  assert.deepEqual(validateAppendInput({ ...base, type: 'receipt', qty: 10 }), {
    ok: true,
    qtySigned: 10,
  });
  assert.deepEqual(validateAppendInput({ ...base, type: 'issue', qty: 10 }), {
    ok: true,
    qtySigned: -10,
  });
  assert.deepEqual(validateAppendInput({ ...base, type: 'transfer', qty: 10 }), {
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
  };
  for (const type of ['issue', 'transfer', 'expire']) {
    assert.equal(
      validateAppendInput({ ...base, type, qty: 76, onHand: 75 }).code,
      'insufficient',
      `${type} above on-hand must be blocked`,
    );
    assert.equal(
      validateAppendInput({ ...base, type, qty: 75, onHand: 75 }).ok,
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
