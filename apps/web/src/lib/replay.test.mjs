// Replay checks against the real repo fixtures.
// Run: npm run test:replay   (Node >= 22 type stripping, no extra deps)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { formatLedgerTime, replay } from './replay.ts';

const eventsUrl = new URL('../../../../fixtures/events.json', import.meta.url);
const events = JSON.parse(readFileSync(eventsUrl, 'utf8'));

test('replay by type matches hand-computed fixture totals', () => {
  const r = replay(events);
  assert.deepEqual(r.byType, { receipt: 550, issue: -457, transfer: -100, adjust: 7, expire: 0 });
  assert.equal(r.grandNet, 100); // S-6: dest credits +60/+40
  assert.equal(r.eventCount, 13);
});

test('ledger time formats the instant, not the UTC slice', () => {
  // Same instant written with Z (appended rows) and +01:00 (seeded rows)
  // must display identically in any local timezone.
  assert.equal(
    formatLedgerTime('2026-12-09T08:14:00Z'),
    formatLedgerTime('2026-12-09T09:14:00+01:00'),
  );
  assert.match(formatLedgerTime('2026-12-09T08:14:00Z'), /^\d{2}:\d{2}$/);
});

test('replay by item derives on-hand per article', () => {
  const r = replay(events);
  const byItem = Object.fromEntries(r.byItem.map((x) => [x.item, x.onHand]));
  assert.equal(byItem['Ciment CPJ-42,5'], 135); // 75 source + 60 Djelfa credit
  assert.equal(byItem['Acier fer à béton'], 45);
  assert.equal(byItem['Câble électrique 3×2,5'], 210);
  assert.equal(byItem['Boulons M12×40'], -290); // -330 source + 40 Djelfa credit
});
