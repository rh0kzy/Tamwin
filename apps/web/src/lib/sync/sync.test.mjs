// Sync-core invariant tests mirroring spikes/week1-sync/run.py (AC-5):
// zero lost events, byte-identical convergence both merge directions,
// every injected conflict flagged, duplicate delivery ignored.
// Run: node --test src/lib/sync/sync.test.mjs   (from apps/web)
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildResolutionEvent, buildResolutionFieldEdit } from './resolution.ts';
import { canonicalJson, detectConflicts, diffEvents, mergeEvents, sortEvents } from './sync.ts';
import { fromStoreRecord, fromWireEvent, toStoreAppendInput, toWireEvent } from './wire.ts';

const ulid = (n) => String(n).padStart(26, '0');
const ts = (minute) => new Date(Date.UTC(2026, 11, 9, 8, minute)).toISOString();
const item = (i) => `item-${String(i).padStart(2, '0')}`;

function stock(n, { origin = 'device-a', qty = 10, type = 'receipt', minute } = {}) {
  const at = ts(minute ?? n);
  return {
    kind: 'stock', id: ulid(n), originDeviceId: origin, updatedAt: at,
    depotId: 'depot-blida', destDepotId: null, itemId: item(1), type, qtySigned: qty,
    refDoc: `RCPT-${n}`, actor: 'clerk-sample', occurredAt: at, recordedAt: at, note: 'sample',
  };
}

function edit(n, entityId, field, newValue, { origin = 'device-a', supersedes = null, minute } = {}) {
  const at = ts(minute ?? n);
  return {
    kind: 'field_edit', id: ulid(n), originDeviceId: origin, updatedAt: at,
    itemId: entityId, field, newValue, supersedesEventId: supersedes,
    refDoc: `EDT-${n}`, actor: 'clerk-sample', occurredAt: at, recordedAt: at,
    note: 'master-data edit (sample)',
  };
}

/** Spike-shaped fixture: shared genesis, divergent stock, 12 injected forks,
 * one sequential chain (must not flag), one same-value fork (must not flag). */
function makePartitions() {
  const genesis = [];
  const genesisId = {};
  for (let i = 1; i <= 14; i++) {
    const field = i % 2 === 1 ? 'min_stock' : 'shelf_life_days';
    genesis.push(edit(i, item(i), field, field === 'min_stock' ? 10 : 365, { minute: i }));
    genesisId[item(i)] = ulid(i);
  }
  const opening = Array.from({ length: 14 }, (_, k) =>
    stock(100 + k, { qty: 200, minute: 100 + k }));

  const injected = [];
  const forksA = [];
  const forksB = [];
  for (let idx = 0; idx < 12; idx++) {
    const i = idx + 1;
    const field = i % 2 === 1 ? 'min_stock' : 'shelf_life_days';
    const va = field === 'min_stock' ? 20 + idx * 3 : 90 + idx * 10;
    const vb = field === 'min_stock' ? 60 + idx * 3 : 180 + idx * 10;
    const ea = edit(400 + idx, item(i), field, va, { supersedes: genesisId[item(i)], minute: 400 + idx });
    const eb = edit(500 + idx, item(i), field, vb, { origin: 'device-b', supersedes: genesisId[item(i)], minute: 500 + idx });
    forksA.push(ea);
    forksB.push(eb);
    injected.push({ entityId: item(i), field, aId: ea.id, bId: eb.id });
  }

  const stockA = Array.from({ length: 10 }, (_, k) =>
    stock(200 + k, { qty: k % 2 ? -4 : 15, type: k % 2 ? 'issue' : 'receipt', minute: 200 + k }));
  const stockB = Array.from({ length: 10 }, (_, k) =>
    stock(300 + k, { origin: 'device-b', qty: k % 2 ? 9 : -2, type: k % 2 ? 'receipt' : 'issue', minute: 300 + k }));

  const seq1 = edit(600, item(13), 'shelf_life_days', 300, { supersedes: genesisId[item(13)], minute: 600 });
  const seq2 = edit(601, item(13), 'shelf_life_days', 301, { supersedes: seq1.id, minute: 601 });
  const sameA = edit(602, item(14), 'min_stock', 42, { supersedes: genesisId[item(14)], minute: 602 });
  const sameB = edit(603, item(14), 'min_stock', 42, { origin: 'device-b', supersedes: genesisId[item(14)], minute: 603 });

  const sideA = [...genesis, ...opening, ...stockA, ...forksA, seq1, seq2, sameA];
  const sideB = [...genesis, ...opening, ...stockB, ...forksB, sameB];
  return { sideA, sideB, injected };
}

test('zero loss: merged set is exactly the union, no duplicates', () => {
  const { sideA, sideB } = makePartitions();
  const { merged } = mergeEvents(sideA, sideB);
  const union = new Set([...sideA, ...sideB].map((e) => e.id));
  assert.equal(merged.length, union.size);
  assert.deepEqual(new Set(merged.map((e) => e.id)), union);
  // every input event survives byte-for-byte (canonical form)
  const byId = new Map(merged.map((e) => [e.id, canonicalJson(e)]));
  for (const e of [...sideA, ...sideB]) assert.equal(byId.get(e.id), canonicalJson(e));
});

test('convergence: merge(A,B) equals merge(B,A), and merge is idempotent', () => {
  const { sideA, sideB } = makePartitions();
  const ab = mergeEvents(sideA, sideB);
  const ba = mergeEvents(sideB, sideA);
  assert.equal(canonicalJson(ab.merged), canonicalJson(ba.merged));
  assert.deepEqual(ab.conflicts, ba.conflicts);
  const again = mergeEvents(ab.merged, sideB);
  assert.deepEqual(again.merged, ab.merged);
  assert.deepEqual(again.conflicts, ab.conflicts);
  // arrival order must not matter: reversed inputs converge identically
  const reversed = mergeEvents([...sideA].reverse(), [...sideB].reverse());
  assert.deepEqual(reversed.merged, ab.merged);
});

test('duplicate delivery is ignored', () => {
  const { sideA } = makePartitions();
  const once = mergeEvents(sideA, []);
  const twice = mergeEvents(sideA, [...sideA, ...sideA]);
  assert.deepEqual(twice.merged, once.merged);
  assert.equal(new Set(twice.merged.map((e) => e.id)).size, twice.merged.length);
});

test('all 12 injected forks flagged; sequential chain and same-value fork are not', () => {
  const { sideA, sideB, injected } = makePartitions();
  const { merged, conflicts } = mergeEvents(sideA, sideB);
  assert.equal(conflicts.length, 12);
  assert.ok(conflicts.every((c) => c.status === 'needs_review'));
  for (const inj of injected) {
    const found = conflicts.find((c) => c.entityId === inj.entityId && c.field === inj.field);
    assert.ok(found, `conflict for ${inj.entityId}.${inj.field}`);
    assert.deepEqual(
      new Set(found.branches.map((b) => b.eventId)),
      new Set([inj.aId, inj.bId]),
    );
  }
  assert.ok(!conflicts.some((c) => c.entityId === item(13)));
  assert.ok(!conflicts.some((c) => c.entityId === item(14)));
  // detectConflicts alone agrees with mergeEvents
  assert.deepEqual(detectConflicts(merged), conflicts);
});

test('merged order is canonical (occurredAt, id)', () => {
  const { sideA, sideB } = makePartitions();
  const { merged } = mergeEvents(sideA, sideB);
  assert.deepEqual(merged, sortEvents(merged));
  const keys = merged.map((e) => `${e.occurredAt}\u0000${e.id}`);
  assert.deepEqual(keys, [...keys].sort());
});

test('diffEvents returns exactly the ids local is missing, sorted', () => {
  const { sideA, sideB } = makePartitions();
  const aIds = sideA.map((e) => e.id);
  const bIds = sideB.map((e) => e.id);
  const missingFromA = diffEvents(aIds, bIds);
  const expected = [...new Set(bIds.filter((id) => !new Set(aIds).has(id)))].sort();
  assert.deepEqual(missingFromA, expected);
  assert.ok(missingFromA.length > 0);
  assert.deepEqual(diffEvents(aIds, aIds), []);
  assert.deepEqual(diffEvents([], []), []);
});

test('mergeEvents is pure: inputs untouched', () => {
  const { sideA, sideB } = makePartitions();
  const beforeA = canonicalJson(sideA);
  const beforeB = canonicalJson(sideB);
  const { merged } = mergeEvents(sideA, sideB);
  assert.equal(canonicalJson(sideA), beforeA);
  assert.equal(canonicalJson(sideB), beforeB);
  assert.notEqual(merged, sideA);
});

test('conflict fingerprint matches the hub fixture (FNV-1a shared id)', () => {
  const genesis = edit(1, 'item-01', 'min_stock', 10, { minute: 1 });
  const forkA = edit(2, 'item-01', 'min_stock', 20, { supersedes: ulid(1), minute: 2 });
  const forkB = edit(3, 'item-01', 'min_stock', 60, { origin: 'device-b', supersedes: ulid(1), minute: 3 });
  const { conflicts } = mergeEvents([genesis, forkA], [forkB]);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].conflictId, 'conflict-4b3a1bd677b7e0c0');
  assert.deepEqual(conflicts[0].forkParentIds, [ulid(1)]);
});

test('buildResolutionEvent returns an exact store-shaped zero-qty audit row', () => {
  const { sideA, sideB } = makePartitions();
  const { conflicts } = mergeEvents(sideA, sideB);
  const conflict = conflicts.find((c) => c.entityId === item(1));
  const chosen = conflict.branches[0];
  const at = '2026-12-09T09:00:00.000Z';
  const row = buildResolutionEvent(conflict, chosen.eventId, 'clerk-x', {
    id: ulid(900), originDeviceId: 'device-a', depotId: 'depot-blida', at,
  });
  assert.deepEqual(Object.keys(row).sort(), [
    'actor', 'depotId', 'id', 'itemId', 'note', 'occurredAt', 'originDeviceId',
    'qtySigned', 'recordedAt', 'refDoc', 'type', 'updatedAt',
  ]);
  assert.equal(row.type, 'adjust');
  assert.equal(row.qtySigned, 0);
  assert.equal(row.refDoc, conflict.conflictId);
  assert.equal(row.itemId, conflict.entityId);
  assert.equal(row.actor, 'clerk-x');
  assert.equal(row.occurredAt, at);
  assert.ok(row.note.includes(chosen.eventId));
  assert.ok(row.note.includes(JSON.stringify(chosen.newValue)));
  assert.throws(
    () => buildResolutionEvent(conflict, ulid(999), 'clerk-x', {
      id: ulid(901), originDeviceId: 'device-a', depotId: 'depot-blida', at,
    }),
    /unknown resolution choice/,
  );
  assert.throws(
    () => buildResolutionEvent(conflict, chosen.eventId, '  ', {
      id: ulid(902), originDeviceId: 'device-a', depotId: 'depot-blida', at,
    }),
    /actor/,
  );
});

test('buildResolutionFieldEdit supersedes every head and clears the conflict', () => {
  const { sideA, sideB } = makePartitions();
  const { merged, conflicts } = mergeEvents(sideA, sideB);
  const conflict = conflicts.find((c) => c.entityId === item(1));
  const chosen = conflict.branches[1];
  const resolution = buildResolutionFieldEdit(conflict, chosen.eventId, 'clerk-x', {
    id: ulid(910), originDeviceId: 'device-a', at: '2026-12-09T09:05:00.000Z',
  });
  assert.equal(resolution.kind, 'field_edit');
  assert.equal(resolution.newValue, chosen.newValue);
  assert.deepEqual(
    resolution.supersedesEventIds,
    conflict.branches.map((b) => b.eventId).sort(),
  );
  const after = mergeEvents(merged, [resolution]);
  assert.equal(after.conflicts.length, conflicts.length - 1);
  assert.ok(!after.conflicts.some((c) => c.entityId === conflict.entityId));
});

test('store <-> sync <-> wire conversions round-trip', () => {
  const record = {
    id: ulid(42), originDeviceId: 'device-a', depotId: 'depot-blida', itemId: item(3),
    type: 'issue', qtySigned: -7, refDoc: 'ISS-0042', actor: 'S. Belkadi',
    occurredAt: ts(42), recordedAt: ts(43), note: 'sample', updatedAt: ts(44),
  };
  const syncStock = fromStoreRecord(record);
  assert.equal(syncStock.kind, 'stock');
  assert.equal(syncStock.qtySigned, -7);

  const wire = toWireEvent(syncStock);
  assert.equal(wire.qty_signed, -7);
  assert.equal(wire.item_id, item(3));
  assert.equal(wire.kind, 'stock');
  assert.deepEqual(fromWireEvent(wire), syncStock);
  assert.deepEqual(toStoreAppendInput(syncStock), {
    id: record.id, originDeviceId: record.originDeviceId, depotId: record.depotId,
    destDepotId: null,
    itemId: record.itemId, type: 'issue', qtySigned: -7, refDoc: 'ISS-0042',
    actor: 'S. Belkadi', occurredAt: record.occurredAt, recordedAt: record.recordedAt,
    note: 'sample',
  });

  const fieldEdit = edit(77, item(2), 'shelf_life_days', 365, { supersedes: ulid(2), minute: 77 });
  const editWire = toWireEvent(fieldEdit);
  assert.equal(editWire.new_value, 365);
  assert.equal(editWire.supersedes_event_id, ulid(2));
  assert.deepEqual(fromWireEvent(editWire), fieldEdit);

  assert.throws(
    () => fromWireEvent({ ...wire, type: 'steal' }),
    /bad type/,
  );
  assert.throws(
    () => fromWireEvent({ ...editWire, new_value: null }),
    /new_value/,
  );
});

test('stock replay over merged union matches independent union sum (zero loss)', () => {
  const { sideA, sideB } = makePartitions();
  const { merged } = mergeEvents(sideA, sideB);
  const byId = new Map();
  for (const e of [...sideA, ...sideB]) byId.set(e.id, e);
  const expected = [...byId.values()]
    .filter((e) => e.kind === 'stock')
    .reduce((acc, e) => acc + e.qtySigned, 0);
  const actual = merged
    .filter((e) => e.kind === 'stock')
    .reduce((acc, e) => acc + e.qtySigned, 0);
  assert.equal(actual, expected);
});
