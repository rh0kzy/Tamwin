// Planner demand derivation (contracts section 5.5): store requests +
// lines + items -> scenario drops (demand_kg/demand_m3 per drop_point).
//
// Honest refusals (never invent data):
// - ERR_PLAN_NO_LINES: no request lines for open requests.
// - ERR_PLAN_ITEM_WEIGHT: a referenced item lacks unitWeightKg /
//   unitVolumeM3 (skus listed via `skus`).
// - ERR_PLAN_DROP_INCOMPLETE: a needed drop lacks lat/lng or a parseable
//   "HH:MM" window.
// - ERR_PLAN_VEHICLE_INCOMPLETE: a vehicle lacks >0 capacity/range fields.
// - ERR_PLAN_DEPOT_INCOMPLETE: depot window missing/invalid.
//
// Pure + synchronous so it is unit-testable in node (derive.test.mjs).

import type {
  DropPointRecord,
  ItemRecord,
  RequestLineRecord,
  RequestRecord,
} from '../types.ts';

export interface PlannerVehicleInput {
  vehicle_id?: string;
  plate?: string;
  capacity_kg?: number | null;
  capacity_m3?: number | null;
  range_km?: number | null;
}

export interface PlannerDrop {
  drop_point_id: string;
  lat: number;
  lng: number;
  window_start_min: number;
  window_end_min: number;
  demand_kg: number;
  demand_m3: number;
}

export interface PlannerScenario {
  seed: number;
  service_time_min: number;
  depot: { window_start_min: number; window_end_min: number };
  drops: PlannerDrop[];
  vehicles: Required<PlannerVehicleInput>[];
}

export type DeriveResult =
  | { ok: true; scenario: PlannerScenario }
  | {
      ok: false;
      code:
        | 'ERR_PLAN_NO_LINES'
        | 'ERR_PLAN_ITEM_WEIGHT'
        | 'ERR_PLAN_DROP_INCOMPLETE'
        | 'ERR_PLAN_VEHICLE_INCOMPLETE'
        | 'ERR_PLAN_DEPOT_INCOMPLETE';
      skus?: string[];
      dropIds?: string[];
    };

/** "HH:MM" (local) -> minutes after midnight, else null. */
export function parseWindowMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

const OPEN_STATUSES = new Set(['open', 'planned', 'waiting']);

export function derivePlannerScenario(input: {
  requests: readonly RequestRecord[];
  requestLines: readonly RequestLineRecord[];
  items: readonly ItemRecord[];
  dropPoints: readonly DropPointRecord[];
  vehicles: readonly PlannerVehicleInput[];
  depotWindow?: { window_start_min?: number; window_end_min?: number } | null;
  seed?: number;
  serviceTimeMin?: number;
}): DeriveResult {
  const openRequests = input.requests.filter((r) => OPEN_STATUSES.has(r.status));
  const openIds = new Set(openRequests.map((r) => r.id));
  const lines = input.requestLines.filter((l) => openIds.has(l.requestId));
  if (lines.length === 0) return { ok: false, code: 'ERR_PLAN_NO_LINES' };

  const itemById = new Map(input.items.map((i) => [i.id, i]));
  const missingSkus = new Set<string>();
  for (const line of lines) {
    const item = itemById.get(line.itemId);
    if (!item || item.unitWeightKg == null || item.unitVolumeM3 == null) {
      missingSkus.add(item?.sku ?? line.itemId);
    }
  }
  if (missingSkus.size > 0) {
    return { ok: false, code: 'ERR_PLAN_ITEM_WEIGHT', skus: [...missingSkus].sort() };
  }

  const requestById = new Map(openRequests.map((r) => [r.id, r]));
  const dropById = new Map(input.dropPoints.map((d) => [d.id, d]));
  const demandByDrop = new Map<string, { kg: number; m3: number }>();
  for (const line of lines) {
    const req = requestById.get(line.requestId);
    if (!req) continue;
    const item = itemById.get(line.itemId);
    if (!item || item.unitWeightKg == null || item.unitVolumeM3 == null) continue;
    const acc = demandByDrop.get(req.dropPointId) ?? { kg: 0, m3: 0 };
    acc.kg += line.qty * item.unitWeightKg;
    acc.m3 += line.qty * item.unitVolumeM3;
    demandByDrop.set(req.dropPointId, acc);
  }

  const incompleteDrops: string[] = [];
  const drops: PlannerDrop[] = [];
  for (const [dropId, demand] of [...demandByDrop.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const drop = dropById.get(dropId);
    const start = parseWindowMinutes(drop?.windowStart);
    const end = parseWindowMinutes(drop?.windowEnd);
    if (
      !drop ||
      drop.lat == null ||
      drop.lng == null ||
      start == null ||
      end == null ||
      start >= end
    ) {
      incompleteDrops.push(dropId);
      continue;
    }
    drops.push({
      drop_point_id: dropId,
      lat: drop.lat,
      lng: drop.lng,
      window_start_min: start,
      window_end_min: end,
      demand_kg: demand.kg,
      demand_m3: demand.m3,
    });
  }
  if (incompleteDrops.length > 0) {
    return { ok: false, code: 'ERR_PLAN_DROP_INCOMPLETE', dropIds: incompleteDrops };
  }
  if (drops.length === 0) return { ok: false, code: 'ERR_PLAN_NO_LINES' };

  const vehicles: PlannerScenario['vehicles'] = [];
  for (const v of input.vehicles) {
    if (
      v.capacity_kg == null ||
      v.capacity_m3 == null ||
      v.range_km == null ||
      !(v.capacity_kg > 0) ||
      !(v.capacity_m3 > 0) ||
      !(v.range_km > 0)
    ) {
      return { ok: false, code: 'ERR_PLAN_VEHICLE_INCOMPLETE' };
    }
    vehicles.push({
      vehicle_id: v.vehicle_id ?? v.plate ?? '',
      plate: v.plate ?? v.vehicle_id ?? '',
      capacity_kg: v.capacity_kg,
      capacity_m3: v.capacity_m3,
      range_km: v.range_km,
    });
  }
  if (vehicles.length === 0) return { ok: false, code: 'ERR_PLAN_VEHICLE_INCOMPLETE' };

  const dw = input.depotWindow;
  if (
    !dw ||
    typeof dw.window_start_min !== 'number' ||
    typeof dw.window_end_min !== 'number' ||
    dw.window_start_min >= dw.window_end_min
  ) {
    return { ok: false, code: 'ERR_PLAN_DEPOT_INCOMPLETE' };
  }

  return {
    ok: true,
    scenario: {
      seed: input.seed ?? 42,
      service_time_min: input.serviceTimeMin ?? 20,
      depot: {
        window_start_min: dw.window_start_min,
        window_end_min: dw.window_end_min,
      },
      drops,
      vehicles,
    },
  };
}
