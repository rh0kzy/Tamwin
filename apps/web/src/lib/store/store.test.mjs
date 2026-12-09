import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import initSqlJs from 'sql.js';
import { createSqlJsLedgerStore } from './ledgerStore.ts';
import { appendWithLatestBytes } from './persist.ts';
import { seedFromEvents } from './seed.ts';
import { createUlidGenerator } from './ulid.ts';

const eventsUrl = new URL('../../../../../fixtures/events.json', import.meta.url);
const EVENTS = JSON.parse(readFileSync(eventsUrl, 'utf8'));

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
