import type { ResupplyRequest, StockEvent } from '../types.ts';
import type { LedgerStore } from './ledgerStore.ts';
import { createUlidGenerator } from './ulid.ts';

/** Sample min-stock thresholds per seeded item (fixture data, labelled sample). */
const SAMPLE_MIN_STOCK: Record<string, number> = {
  'Ciment CPJ-42,5': 100,
  'Acier fer à béton': 100,
  'Câble électrique 3×2,5': 50,
  'Boulons M12×40': 0,
};

/** Real Arabic names for the seeded fixture items (fallback: French name). */
const SAMPLE_NAME_AR: Record<string, string> = {
  'Ciment CPJ-42,5': 'إسمنت CPJ-42,5',
  'Acier fer à béton': 'فولاذ التسليح',
  'Câble électrique 3×2,5': 'كابل كهربائي 3×2,5',
  'Boulons M12×40': 'براغي M12×40',
};

export interface SeedResult {
  depotId: string;
  /** Second seeded depot (Djelfa), transfer destination in fixtures (S-6). */
  destDepotId?: string;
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
 * Item names: fixture events carry French names; SAMPLE_NAME_AR gives
 * the four seeded items real Arabic names (unknown items fall back to
 * the French name rather than an invented translation).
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
    return {
      depotId: depots[0]?.id ?? existingEvents[0].depotId,
      destDepotId:
        depots.find((d) => d.nameFr === 'Djelfa')?.id ??
        existingEvents.find((e) => e.destDepotId)?.destDepotId ??
        undefined,
      itemIdByName,
    };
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
  // S-6: destination-aware transfers need a second depot in the seed.
  const destDepotId = nextId();
  await store.upsertDepot({
    id: destDepotId,
    nameFr: 'Djelfa',
    nameAr: 'الجلفة',
    wilayaCode: '17',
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
        nameAr: SAMPLE_NAME_AR[event.item] ?? event.item,
        unit: '',
        minStock: SAMPLE_MIN_STOCK[event.item] ?? 0,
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
        destDepotId: event.type === 'transfer' ? destDepotId : null,
        itemId: itemIdByName[event.item],
        type: event.type,
        qtySigned: event.qtySigned,
        refDoc: event.ref,
        actor: event.actor,
        occurredAt,
        recordedAt: occurredAt,
        // Tagged sample: these rows exist only to seed a fresh DB once.
        note: 'fixture-sample',
      };
    }),
  );

  return { depotId, destDepotId, itemIdByName };
}

export interface SeedRequestsResult {
  dropPointIdByLabel: Record<string, string>;
}

/**
 * Seed resupply requests + their drop points once from the fixture
 * (sample data). Idempotent: a no-op when requests already exist.
 * The fixture carries no request lines, so request_lines stay empty
 * until the planner slice writes real lines — nothing is invented here.
 * The fixture `truck` field is planner output, not request data, and is
 * deliberately not stored on the request.
 */
export async function seedRequestsFromFixture(
  store: LedgerStore,
  requests: ResupplyRequest[],
  deviceId: string,
  depotId: string,
): Promise<SeedRequestsResult> {
  const existing = await store.listRequests();
  if (existing.length > 0) {
    const drops = await store.listDropPoints();
    const dropPointIdByLabel: Record<string, string> = {};
    for (const drop of drops) dropPointIdByLabel[drop.labelFr] = drop.id;
    return { dropPointIdByLabel };
  }

  let currentMs = Date.parse('2026-12-09T00:00:00Z');
  const nextId = createUlidGenerator(() => currentMs, lcgRand(20261210));
  const dropPointIdByLabel: Record<string, string> = {};

  for (const request of requests) {
    if (!dropPointIdByLabel[request.drop.fr]) {
      const dropId = nextId();
      dropPointIdByLabel[request.drop.fr] = dropId;
      await store.upsertDropPoint({
        id: dropId,
        labelFr: request.drop.fr,
        labelAr: request.drop.ar,
      });
    }
    await store.upsertRequest({
      id: request.id,
      unitFr: request.unit.fr,
      unitAr: request.unit.ar,
      depotId,
      dropPointId: dropPointIdByLabel[request.drop.fr],
      priority: request.priority,
      neededByFr: request.neededBy.fr,
      neededByAr: request.neededBy.ar,
      status: request.state,
      createdBy: '',
      originDeviceId: deviceId,
      updatedAt: '2026-12-09T00:00:00Z',
    });
    currentMs += 1000;
  }

  return { dropPointIdByLabel };
}
