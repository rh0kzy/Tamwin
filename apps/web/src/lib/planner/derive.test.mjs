import assert from 'node:assert/strict';
import test from 'node:test';
import { derivePlannerScenario, parseWindowMinutes } from './derive.ts';

const base = {
  requests: [
    {
      id: 'REQ-1',
      unitFr: 'U1',
      unitAr: 'U1',
      depotId: 'd1',
      dropPointId: 'drop-1',
      priority: 'high',
      neededByFr: '',
      neededByAr: '',
      status: 'waiting',
      createdBy: '',
      originDeviceId: 'dev',
      updatedAt: '',
    },
  ],
  requestLines: [
    { id: 'L1', requestId: 'REQ-1', itemId: 'i1', qty: 10, originDeviceId: 'dev', updatedAt: '' },
  ],
  items: [
    {
      id: 'i1',
      sku: 'CIM-425',
      nameFr: 'Ciment',
      nameAr: 'Ciment',
      unit: 'sac',
      unitWeightKg: 50,
      unitVolumeM3: 0.04,
    },
  ],
  dropPoints: [
    {
      id: 'drop-1',
      labelFr: 'Laghouat',
      labelAr: 'Laghouat',
      lat: 33.8,
      lng: 2.88,
      windowStart: '07:00',
      windowEnd: '13:00',
    },
  ],
  vehicles: [
    { vehicle_id: 'v1', plate: 'T-01', capacity_kg: 9000, capacity_m3: 32, range_km: 850 },
  ],
  depotWindow: { window_start_min: 360, window_end_min: 1200 },
};

test('parseWindowMinutes parses HH:MM, rejects junk', () => {
  assert.equal(parseWindowMinutes('07:30'), 450);
  assert.equal(parseWindowMinutes('7:05'), 425);
  assert.equal(parseWindowMinutes('25:00'), null);
  assert.equal(parseWindowMinutes(null), null);
  assert.equal(parseWindowMinutes(''), null);
});

test('derives per-drop demand from lines x item weight/volume', () => {
  const r = derivePlannerScenario(base);
  assert.equal(r.ok, true);
  assert.equal(r.scenario.drops.length, 1);
  assert.equal(r.scenario.drops[0].demand_kg, 500);
  assert.equal(r.scenario.drops[0].demand_m3, 0.4);
  assert.equal(r.scenario.drops[0].window_start_min, 420);
  assert.equal(r.scenario.drops[0].drop_point_id, 'drop-1');
});

test('refuses with ERR_PLAN_ITEM_WEIGHT when weight/volume missing (never invents)', () => {
  const r = derivePlannerScenario({
    ...base,
    items: [{ ...base.items[0], unitWeightKg: null }],
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'ERR_PLAN_ITEM_WEIGHT');
  assert.deepEqual(r.skus, ['CIM-425']);
});

test('refuses with ERR_PLAN_NO_LINES when no lines for open requests', () => {
  const r = derivePlannerScenario({ ...base, requestLines: [] });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'ERR_PLAN_NO_LINES');
});

test('refuses incomplete drop / vehicle / depot', () => {
  const drop = derivePlannerScenario({
    ...base,
    dropPoints: [{ ...base.dropPoints[0], lat: null }],
  });
  assert.equal(drop.ok, false);
  assert.equal(drop.code, 'ERR_PLAN_DROP_INCOMPLETE');

  const veh = derivePlannerScenario({
    ...base,
    vehicles: [{ vehicle_id: 'v1', plate: 'T-01', capacity_kg: 9000 }],
  });
  assert.equal(veh.ok, false);
  assert.equal(veh.code, 'ERR_PLAN_VEHICLE_INCOMPLETE');

  const depot = derivePlannerScenario({ ...base, depotWindow: null });
  assert.equal(depot.ok, false);
  assert.equal(depot.code, 'ERR_PLAN_DEPOT_INCOMPLETE');
});
