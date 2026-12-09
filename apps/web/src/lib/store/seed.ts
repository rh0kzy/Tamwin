import type { StockEvent } from '../types.ts';
import type { LedgerStore } from './ledgerStore.ts';
import { createUlidGenerator } from './ulid.ts';

export interface SeedResult {
  depotId: string;
  itemIdByName: Record<string, string>;
}

// Deterministic PRNG so a fresh seed always produces the same ids.
function lcgRand(seedStart: number): () => number {
  let s = seedStart;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

/**
 * Seed the store once from the fixture events (sample data, labelled as
 * such everywhere it is shown). No-op when events already exist.
 * Item names: fixtures carry French names only; nameAr mirrors nameFr —
 * the same debt the fixture UI already has (items are shown as-is).
 */
export async function seedFromEvents(
  store: LedgerStore,
  events: StockEvent[],
  deviceId: string,
): Promise<SeedResult> {
  const existingEvents = await store.listEvents();
  if (existingEvents.length > 0) {
    const depots = await store.listDepots();
    const items = await store.listItems();
    const itemIdByName: Record<string, string> = {};
    for (const item of items) itemIdByName[item.nameFr] = item.id;
    return { depotId: depots[0]?.id ?? existingEvents[0].depotId, itemIdByName };
  }

  let currentMs = Date.parse('2026-12-09T00:00:00Z');
  const nextId = createUlidGenerator(() => currentMs, lcgRand(20261209));

  await store.ensureDevice(deviceId, 'Seed device');
  const depotId = nextId();
  await store.upsertDepot({
    id: depotId,
    nameFr: 'Blida',
    nameAr: 'البليدة',
    wilayaCode: '09',
  });

  const itemIdByName: Record<string, string> = {};
  let itemCounter = 0;
  for (const event of events) {
    if (!itemIdByName[event.item]) {
      itemCounter += 1;
      const itemId = nextId();
      itemIdByName[event.item] = itemId;
      await store.upsertItem({
        id: itemId,
        sku: `ITEM-${String(itemCounter).padStart(2, '0')}`,
        nameFr: event.item,
        nameAr: event.item,
        unit: '',
      });
    }
  }

  // One transaction + one persist for the whole seed: an interrupted
  // first load can never leave a partial fixture ledger behind.
  await store.appendEventsBatch(
    events.map((event) => {
      const occurredAt = `2026-12-09T${event.time}:00+01:00`;
      currentMs = Date.parse(occurredAt);
      return {
        id: nextId(),
        originDeviceId: deviceId,
        depotId,
        itemId: itemIdByName[event.item],
        type: event.type,
        qtySigned: event.qtySigned,
        refDoc: event.ref,
        actor: event.actor,
        occurredAt,
        recordedAt: occurredAt,
        note: '',
      };
    }),
  );

  return { depotId, itemIdByName };
}
