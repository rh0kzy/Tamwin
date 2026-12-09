// B-3 — ledger replay property (measured, actual repo code paths).
//
// Code paths used (no reimplementation of replay arithmetic):
//   * apps/web/src/lib/replay.ts            -> replay()        (pure TS replay)
//   * apps/web/src/lib/store/ledgerStore.ts -> store.replay()  (SQL aggregation
//     over stock_events + rebuilt cells; seeded via store/seed.ts
//     seedFromEvents, exported/imported via exportBytes/importBytes)
//   * apps/web/src/lib/sync/sync.ts         -> mergeEvents()   (set-union by
//     event id — the layer where duplicate deliveries are collapsed)
//
// Honest finding baked into the checks: replay.ts itself sums whatever
// list it is given and does NOT dedupe by id. Idempotence by ULID lives
// in the layers around it (sync mergeEvents here; the hub's INSERT OR
// IGNORE in B-2; the store's PRIMARY KEY + seed-once guard in the
// LedgerStore cases). The checks assert exactly that, case by case.
//
// Run:  node benchmarks/b3_replay.mjs     (Node >= 22 type stripping,
//       apps/web deps installed for sql.js — see run_benchmarks.sh)
// Exit 0 only if every check passes. Assertions throw via node:assert.
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { replay } from '../apps/web/src/lib/replay.ts';
import { mergeEvents } from '../apps/web/src/lib/sync/sync.ts';
import { createSqlJsLedgerStore } from '../apps/web/src/lib/store/ledgerStore.ts';
import { seedFromEvents } from '../apps/web/src/lib/store/seed.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = new URL('..', import.meta.url);
const fixtureEvents = JSON.parse(
  readFileSync(new URL('../fixtures/events.json', import.meta.url), 'utf8'));

const checks = [];
function check(name, fn) {
  try {
    const detail = fn() ?? 'ok';
    checks.push({ name, pass: true, detail: String(detail) });
    console.log(`[PASS] ${name} — ${detail}`);
  } catch (err) {
    checks.push({ name, pass: false, detail: String(err?.message ?? err) });
    console.log(`[FAIL] ${name} — ${err?.message ?? err}`);
  }
}
async function checkAsync(name, fn) {
  try {
    const detail = await fn();
    checks.push({ name, pass: true, detail: String(detail ?? 'ok') });
    console.log(`[PASS] ${name} — ${detail}`);
  } catch (err) {
    checks.push({ name, pass: false, detail: String(err?.message ?? err) });
    console.log(`[FAIL] ${name} — ${err?.message ?? err}`);
  }
}

// Deterministic shuffle (LCG, same family as the seed PRNG in seed.ts).
function shuffled(arr, seed) {
  const a = [...arr];
  let s = seed >>> 0;
  const rand = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const byItemSorted = (r) =>
  [...r.byItem].sort((x, y) => (x.item < y.item ? -1 : 1))
    .map((x) => ({ item: x.item, onHand: x.onHand, eventCount: x.eventCount }));

// Fixture events carry short ids (EVT-001); give them ULID-shaped ids for
// the sync-merge cases (harness glue only — mergeEvents dedupes by id).
const toSyncEvent = (e, i) => ({
  id: String(i + 1).padStart(26, '0'),
  kind: 'stock',
  originDeviceId: 'bench-device',
  updatedAt: `2026-12-09T${e.time}:00+01:00`,
  depotId: 'depot-blida',
  destDepotId: e.dest ? 'depot-djelfa' : null,
  itemId: e.item,
  type: e.type,
  qtySigned: e.qtySigned,
  refDoc: e.ref,
  actor: e.actor,
  occurredAt: `2026-12-09T${e.time}:00+01:00`,
  recordedAt: `2026-12-09T${e.time}:00+01:00`,
  note: 'benchmark sample (fixture)',
});
// Map merged sync events back to the replay.ts input shape (field-name
// glue; the arithmetic is still replay.ts's).
const fromSyncEvent = (e) => ({
  id: e.id, type: e.type, item: e.itemId, qtySigned: e.qtySigned,
  dest: e.destDepotId ? 'Djelfa' : undefined,
});

const timings = {};

// --- Case 1: baseline replay.ts on the committed fixture ------------------
const base = replay(fixtureEvents);
check('replay.ts baseline matches hand-computed fixture totals', () => {
  assert.deepEqual(base.byType, { receipt: 550, issue: -457, transfer: -100, adjust: 7, expire: 0 });
  assert.equal(base.grandNet, 100);
  assert.equal(base.eventCount, 13);
  const byName = Object.fromEntries(base.byItem.map((x) => [x.item, x.onHand]));
  assert.deepEqual(byName, {
    'Ciment CPJ-42,5': 135, 'Acier fer à béton': 45,
    'Câble électrique 3×2,5': 210, 'Boulons M12×40': -290,
  });
  return `byType=${JSON.stringify(base.byType)} grandNet=${base.grandNet} events=${base.eventCount}`;
});

// Timing: median of replay.ts over the fixture (1000 iterations).
{
  const samples = [];
  for (let i = 0; i < 1000; i++) {
    const t0 = performance.now();
    replay(fixtureEvents);
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  timings.replay_ts_median_ms = samples[Math.floor(samples.length / 2)];
  timings.replay_ts_iterations = 1000;
}

// --- Case 2: export -> replay (JSON round-trip into replay.ts) ------------
check('export->replay (JSON round-trip) reproduces replay.ts figures exactly', () => {
  const exported = JSON.stringify(fixtureEvents);
  const restored = replay(JSON.parse(exported));
  assert.deepEqual(restored.byType, base.byType);
  assert.equal(restored.grandNet, base.grandNet);
  assert.equal(restored.eventCount, base.eventCount);
  assert.deepEqual(byItemSorted(restored), byItemSorted(base));
  return 'JSON stringify/parse round-trip deep-equal';
});

// --- Case 3: shuffled order into replay.ts ---------------------------------
check('shuffled order replays to identical replay.ts totals', () => {
  for (const seed of [1, 42, 20261209]) {
    const r = replay(shuffled(fixtureEvents, seed));
    assert.deepEqual(r.byType, base.byType, `seed ${seed} byType`);
    assert.equal(r.grandNet, base.grandNet, `seed ${seed} grandNet`);
    assert.equal(r.eventCount, base.eventCount, `seed ${seed} eventCount`);
    assert.deepEqual(byItemSorted(r), byItemSorted(base), `seed ${seed} byItem`);
  }
  return '3 seeded shuffles identical (byItem compared order-sorted)';
});

// --- Case 4: duplicated deliveries -----------------------------------------
check('replay.ts alone does NOT dedupe (documented layering)', () => {
  const dup = replay([...fixtureEvents, ...fixtureEvents]);
  // Summing a doubled list doubles the money — replay() has no id logic.
  assert.equal(dup.eventCount, 26);
  assert.equal(dup.grandNet, 200);
  assert.notEqual(dup.grandNet, base.grandNet);
  return 'duplicated input doubles grandNet 100->200: dedupe belongs to merge/store layers';
});

check('duplicate deliveries collapse via sync mergeEvents (by ULID), then replay identical', () => {
  const syncEvents = fixtureEvents.map(toSyncEvent);
  const doubled = shuffled([...syncEvents, ...syncEvents], 7);
  const { merged } = mergeEvents([], doubled);
  assert.equal(merged.length, 13);
  const r = replay(merged.map(fromSyncEvent));
  assert.deepEqual(r.byType, base.byType);
  assert.equal(r.grandNet, base.grandNet);
  assert.equal(r.eventCount, 13);
  assert.deepEqual(byItemSorted(r), byItemSorted(base));
  return `26 deliveries (each x2, shuffled) -> merged ${merged.length} -> grandNet ${r.grandNet}`;
});

check('mergeEvents is direction-independent', () => {
  const syncEvents = fixtureEvents.map(toSyncEvent);
  const a = syncEvents.slice(0, 7);
  const b = syncEvents.slice(7);
  const ab = mergeEvents(a, b).merged.map((e) => e.id);
  const ba = mergeEvents(b, a).merged.map((e) => e.id);
  assert.deepEqual(ab, ba);
  assert.equal(ab.length, 13);
  return 'mergeEvents(a,b) ids == mergeEvents(b,a) ids';
});

// --- Case 5: LedgerStore (sql.js) seeded replay + export/import ------------
let seededReplay = null;
await checkAsync('LedgerStore seeded replay matches replay.ts figures', async () => {
  const store = await createSqlJsLedgerStore();
  await store.init();
  const t0 = performance.now();
  await seedFromEvents(store, fixtureEvents, 'bench-device');
  seededReplay = await store.replay();
  timings.store_seed_and_replay_ms = performance.now() - t0;
  assert.deepEqual(seededReplay.byType, base.byType);
  assert.equal(seededReplay.grandNet, base.grandNet);
  assert.equal(seededReplay.eventCount, 13);
  const byName = Object.fromEntries(seededReplay.byItem.map((x) => [x.itemName, x.onHand]));
  assert.deepEqual(byName, {
    'Ciment CPJ-42,5': 135, 'Acier fer à béton': 45,
    'Câble électrique 3×2,5': 210, 'Boulons M12×40': -290,
  });
  return `store grandNet=${seededReplay.grandNet} byType=${JSON.stringify(seededReplay.byType)}`;
  // NB: store kept open via closure below through globalThis handle.
});

await checkAsync('LedgerStore exportBytes->importBytes replay identical', async () => {
  // Rebuild a seeded store here so this case is independent of case order.
  const store = await createSqlJsLedgerStore();
  await store.init();
  await seedFromEvents(store, fixtureEvents, 'bench-device');
  const before = await store.replay();
  const restored = await createSqlJsLedgerStore();
  await restored.init();
  await restored.importBytes(store.exportBytes());
  const after = await restored.replay();
  assert.deepEqual(after, before);
  // Re-seed (duplicate delivery of the whole fixture) is a store no-op.
  await seedFromEvents(restored, fixtureEvents, 'bench-device');
  const reseeded = await restored.replay();
  assert.deepEqual(reseeded, before);
  assert.equal((await restored.listEvents()).length, 13);
  restored.close();
  store.close();
  return 'bytes round-trip deep-equal; re-seed after restore still 13 events, same replay';
});

await checkAsync('LedgerStore seeded from shuffled fixture replays to identical totals', async () => {
  const store = await createSqlJsLedgerStore();
  await store.init();
  await seedFromEvents(store, shuffled(fixtureEvents, 99), 'bench-device');
  const r = await store.replay();
  assert.equal(r.grandNet, base.grandNet);
  assert.equal(r.eventCount, 13);
  assert.deepEqual(r.byType, base.byType);
  const byName = Object.fromEntries(r.byItem.map((x) => [x.itemName, x.onHand]));
  assert.deepEqual(byName, {
    'Ciment CPJ-42,5': 135, 'Acier fer à béton': 45,
    'Câble électrique 3×2,5': 210, 'Boulons M12×40': -290,
  });
  store.close();
  return 'shuffled seed -> identical byType/grandNet/byItem';
});

// --- Results ----------------------------------------------------------------
let gitSha = '';
try {
  gitSha = execSync('git -C ' + fileURLToPath(repoRoot) + ' rev-parse HEAD',
    { encoding: 'utf8' }).trim();
} catch { gitSha = 'unknown'; }

const results = {
  benchmark: 'B-3 ledger replay property',
  generated_at_utc: new Date().toISOString(),
  machine: {
    platform: `${process.platform} ${process.arch}`,
    node: process.version,
    cpu_count: (await import('node:os')).cpus().length,
    git_sha: gitSha,
  },
  code_paths: [
    'apps/web/src/lib/replay.ts replay()',
    'apps/web/src/lib/store/ledgerStore.ts store.replay() (seeded via seed.ts seedFromEvents, sql.js)',
    'apps/web/src/lib/sync/sync.ts mergeEvents() (ULID set-union dedupe layer)',
  ],
  inputs: { fixture: 'fixtures/events.json', events: fixtureEvents.length },
  baseline_replay_ts: {
    byType: base.byType, grandNet: base.grandNet, eventCount: base.eventCount,
    byItem: byItemSorted(base),
  },
  store_seeded_replay: seededReplay,
  timings,
  checks,
  verdict: checks.every((c) => c.pass) ? 'PASS' : 'FAIL',
};

mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
const out = new URL('./results/b3.json', import.meta.url);
writeFileSync(out, JSON.stringify(results, null, 2) + '\n');

console.log(`B-3 replay.ts median ${timings.replay_ts_median_ms?.toFixed(4)} ms over ${timings.replay_ts_iterations} iterations; ` +
  `store seed+replay ${timings.store_seed_and_replay_ms?.toFixed(1)} ms`);
console.log(`VERDICT: ${results.verdict}  results: ${fileURLToPath(out)}`);
process.exit(results.verdict === 'PASS' ? 0 : 1);
