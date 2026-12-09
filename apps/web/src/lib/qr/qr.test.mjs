import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodePayload,
  detectQrCode,
  encodePayload,
  generateQrDataUrl,
  parseManualEntry,
  parseScanned,
} from './index.ts';

const INPUT = {
  event_id: 'EVT-TEST-001',
  ref_doc: 'BON-900',
  sku: 'CIM-425',
  qty: -45,
  type: 'issue',
  issued_at: '2026-12-09T09:22:00+01:00',
  device_id: 'device-test-1',
};

async function expectCode(promise, code) {
  await assert.rejects(promise, (err) => {
    assert.equal(err.code, code, `expected code ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

test('encode -> decode round-trip preserves the payload exactly', async () => {
  const encoded = await encodePayload(INPUT);
  const parsed = JSON.parse(encoded);
  assert.deepEqual(Object.keys(parsed), [
    'v',
    'event_id',
    'ref_doc',
    'sku',
    'qty',
    'type',
    'issued_at',
    'device_id',
    'checksum',
  ]);
  assert.match(parsed.checksum, /^[0-9a-f]{16}$/);
  assert.deepEqual(await decodePayload(encoded), { v: 1, ...INPUT });
  const scanned = await parseScanned(encoded);
  assert.equal(scanned.ok, true);
  assert.deepEqual(scanned.payload, { v: 1, ...INPUT });
});

test('tampering qty without fixing the checksum fails', async () => {
  const encoded = await encodePayload(INPUT);
  const tampered = encoded.replace('"qty":-45', '"qty":-46');
  assert.notEqual(tampered, encoded);
  await expectCode(decodePayload(tampered), 'checksum_mismatch');
});

test('tampering the checksum itself fails', async () => {
  const encoded = await encodePayload(INPUT);
  const obj = JSON.parse(encoded);
  obj.checksum = obj.checksum.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
  await expectCode(decodePayload(JSON.stringify(obj)), 'checksum_mismatch');
});

test('malformed JSON yields a typed error, never a throw from parseScanned', async () => {
  const scanned = await parseScanned('not json{');
  assert.equal(scanned.ok, false);
  assert.equal(scanned.error.code, 'malformed_json');
  await expectCode(decodePayload('not json{'), 'malformed_json');
});

test('oversized payload fails before JSON parsing', async () => {
  const scanned = await parseScanned('x'.repeat(5000));
  assert.equal(scanned.ok, false);
  assert.equal(scanned.error.code, 'too_large');
});

test('unknown version fails as unsupported_version', async () => {
  const encoded = await encodePayload(INPUT);
  const obj = JSON.parse(encoded);
  obj.v = 2;
  await expectCode(decodePayload(JSON.stringify(obj)), 'unsupported_version');
});

test('extra field fails as unknown_field', async () => {
  const encoded = await encodePayload(INPUT);
  const obj = JSON.parse(encoded);
  obj.comment = 'hi';
  await expectCode(decodePayload(JSON.stringify(obj)), 'unknown_field');
});

test('missing field fails as missing_field', async () => {
  const encoded = await encodePayload(INPUT);
  const obj = JSON.parse(encoded);
  delete obj.sku;
  await expectCode(decodePayload(JSON.stringify(obj)), 'missing_field');
});

test('bad type, zero qty and bad issued_at fail as invalid_field', async () => {
  const encoded = await encodePayload(INPUT);
  for (const mutate of [
    (o) => (o.type = 'steal'),
    (o) => (o.qty = 0),
    (o) => (o.qty = 1.5),
    (o) => (o.issued_at = 'yesterday-ish'),
    (o) => (o.event_id = '  '),
  ]) {
    const obj = JSON.parse(encoded);
    mutate(obj);
    await expectCode(decodePayload(JSON.stringify(obj)), 'invalid_field');
  }
});

test('encodePayload rejects invalid input with a typed error', async () => {
  await expectCode(encodePayload({ ...INPUT, qty: 0 }), 'invalid_field');
  await expectCode(encodePayload({ ...INPUT, sku: '' }), 'invalid_field');
});

test('generateQrDataUrl returns a PNG data URL from text or payload', async () => {
  const encoded = await encodePayload(INPUT);
  const fromText = await generateQrDataUrl(encoded);
  assert.match(fromText, /^data:image\/png;base64,/);
  assert.ok(fromText.length > 200);
  const fromPayload = await generateQrDataUrl(INPUT);
  assert.match(fromPayload, /^data:image\/png;base64,/);
});

test('parseManualEntry trims surrounding whitespace (manual fallback)', async () => {
  const encoded = await encodePayload(INPUT);
  const scanned = await parseManualEntry(`  ${encoded}\n`);
  assert.equal(scanned.ok, true);
});

test('detectQrCode uses an injected detector and reports no-barcode', async () => {
  const encoded = await encodePayload(INPUT);
  const fake = { detect: async () => [{ rawValue: encoded }] };
  const found = await detectQrCode('fake-source', fake);
  assert.equal(found.ok, true);
  assert.equal(found.payload.sku, 'CIM-425');

  const empty = await detectQrCode('fake-source', { detect: async () => [] });
  assert.equal(empty.ok, false);
  assert.equal(empty.error.code, 'no_barcode_found');
});

test('detectQrCode reports detector_unavailable when no detector exists', async () => {
  const scanned = await detectQrCode('fake-source');
  assert.equal(scanned.ok, false);
  assert.equal(scanned.error.code, 'detector_unavailable');
});

import { confirmScannedPayload, createSubmitGuard } from './confirm.ts';

// --- Reviewer blocker regression: double-submit confirmScan races ---
// Two overlapping confirm calls for the same payload must append
// exactly 1 event; a sequential re-confirm must be a duplicate.

function fakeConfirmDeps(overrides = {}) {
  const appended = [];
  const storeEvents = [];
  const deps = {
    appendEvent: async (input) => {
      await new Promise((r) => setTimeout(r, 25)); // slow persist: overlap window
      appended.push(input);
      storeEvents.push({ id: input.id ?? 'generated', note: input.note ?? '' });
    },
    listEvents: async () => [...storeEvents],
    resolveItemId: (sku) => (sku === 'CIM-425' ? 'item-ciment' : null),
    depotId: 'depot-blida',
    actor: 'S. Belkadi',
    scannedIds: () => [],
    recordScanned: () => {},
    guard: createSubmitGuard(),
    ...overrides,
  };
  return { deps, appended, storeEvents };
}

const CONFIRM_PAYLOAD = {
  v: 1,
  event_id: 'EVT-CONFIRM-001',
  ref_doc: 'BON-CONFIRM',
  sku: 'CIM-425',
  qty: -45,
  type: 'issue',
  issued_at: '2026-12-09T09:22:00+01:00',
  device_id: 'device-test-1',
};

test('double-submit: two overlapping confirms append exactly 1 event', async () => {
  const { deps, appended } = fakeConfirmDeps();
  const [r1, r2] = await Promise.all([
    confirmScannedPayload(CONFIRM_PAYLOAD, deps),
    confirmScannedPayload(CONFIRM_PAYLOAD, deps),
  ]);
  assert.equal(appended.length, 1, 'exactly one append despite double submit');
  assert.deepEqual([r1.status, r2.status].sort(), ['busy', 'written']);
  assert.equal(appended[0].note, 'qr-scan:EVT-CONFIRM-001');
});

test('sequential re-confirm after write is duplicate, still 1 event', async () => {
  const { deps, appended } = fakeConfirmDeps();
  const first = await confirmScannedPayload(CONFIRM_PAYLOAD, deps);
  assert.equal(first.status, 'written');
  const second = await confirmScannedPayload(CONFIRM_PAYLOAD, deps);
  assert.equal(second.status, 'duplicate');
  assert.equal(appended.length, 1);
});

// --- T3 cross-tab regression: atomic confirm-append path ---
// Each tab has its OWN submit guard, so two tabs confirming the same
// payload both pass guard 1. The store-level atomic check (under the
// provider's cross-tab ledger lock) must still write exactly 1 event.

function fakeAtomicDeps(overrides = {}) {
  const writtenInputs = [];
  const storeEvents = [];
  let chain = Promise.resolve();
  let atomicCalls = 0;
  const withLock = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => {},
      () => {},
    );
    return run;
  };
  const deps = {
    // Fallback paths must NOT be used on the atomic path.
    appendEvent: async () => {
      throw new Error('fallback appendEvent must not be called');
    },
    listEvents: async () => {
      throw new Error('fallback listEvents must not be called');
    },
    appendIfAbsent: (input, absent) =>
      withLock(async () => {
        atomicCalls += 1;
        await new Promise((r) => setTimeout(r, 15)); // overlap window inside the lock
        const dup =
          storeEvents.some((e) => e.id === absent.eventId) ||
          storeEvents.some((e) => e.note === absent.refNote);
        if (dup) return 'duplicate';
        writtenInputs.push(input);
        storeEvents.push({ id: 'generated', note: input.note ?? '' });
        return 'written';
      }),
    resolveItemId: (sku) => (sku === 'CIM-425' ? 'item-ciment' : null),
    depotId: 'depot-blida',
    actor: 'S. Belkadi',
    scannedIds: () => [],
    recordScanned: () => {},
    guard: createSubmitGuard(),
    ...overrides,
  };
  return { deps, writtenInputs, storeEvents, atomicCalls: () => atomicCalls };
}

test('cross-tab: two tabs (separate guards) confirming same payload write exactly 1', async () => {
  const tabA = fakeAtomicDeps();
  const tabB = fakeAtomicDeps({ guard: createSubmitGuard() });
  // Share one backing store + lock across the two simulated tabs by
  // pointing B at A's appendIfAbsent implementation state.
  tabB.deps.appendIfAbsent = tabA.deps.appendIfAbsent;
  const [r1, r2] = await Promise.all([
    confirmScannedPayload(CONFIRM_PAYLOAD, tabA.deps),
    confirmScannedPayload(CONFIRM_PAYLOAD, tabB.deps),
  ]);
  assert.equal(tabA.writtenInputs.length, 1, 'exactly one event written across tabs');
  assert.deepEqual([r1.status, r2.status].sort(), ['duplicate', 'written']);
  assert.equal(tabA.writtenInputs[0].note, 'qr-scan:EVT-CONFIRM-001');
});

test('atomic path: sequential re-confirm is duplicate, still 1 event', async () => {
  const { deps, writtenInputs } = fakeAtomicDeps();
  const first = await confirmScannedPayload(CONFIRM_PAYLOAD, deps);
  assert.equal(first.status, 'written');
  const second = await confirmScannedPayload(CONFIRM_PAYLOAD, deps);
  assert.equal(second.status, 'duplicate');
  assert.equal(writtenInputs.length, 1);
});

test('atomic path: device-local scanned id short-circuits before the store', async () => {
  const { deps, writtenInputs, atomicCalls } = fakeAtomicDeps({
    scannedIds: () => ['EVT-CONFIRM-001'],
  });
  const result = await confirmScannedPayload(CONFIRM_PAYLOAD, deps);
  assert.equal(result.status, 'duplicate');
  assert.equal(atomicCalls(), 0, 'store lock never taken');
  assert.equal(writtenInputs.length, 0);
});

test('confirm refuses unknown sku and transfer without appending', async () => {
  const { deps, appended } = fakeConfirmDeps();
  const unknown = await confirmScannedPayload({ ...CONFIRM_PAYLOAD, sku: 'NOPE-1' }, deps);
  assert.equal(unknown.status, 'unknown-sku');
  const transfer = await confirmScannedPayload({ ...CONFIRM_PAYLOAD, type: 'transfer' }, deps);
  assert.equal(transfer.status, 'transfer-unsupported');
  assert.equal(appended.length, 0);
});
