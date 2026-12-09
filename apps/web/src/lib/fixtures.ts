import type {
  ConflictFixture,
  Corridor,
  DashboardFixture,
  ResupplyRequest,
  StockEvent,
  Truck,
  Voucher,
} from './types';

// Canonical sample data lives at the repo root in fixtures/*.json
// (generated from the design mockup; labelled sample/prototype everywhere
// it is shown). Components import from here — never hardcode sample rows.
// P0 rollout: EVENTS/REQUESTS now only SEED a fresh store once (tagged
// sample, see lib/store/seed.ts); DASHBOARD/VOUCHER exports are retained
// as historical sample files but no view reads them any more — dashboard
// KPIs/recent/queue and the voucher all derive from the LedgerStore.
// TRUCKS/CORRIDOR remain the planner slice's schematic fixture data.
import conflictJson from '../../../../fixtures/conflict.json';
import corridorJson from '../../../../fixtures/corridor.json';
import dashboardJson from '../../../../fixtures/dashboard.json';
import eventsJson from '../../../../fixtures/events.json';
import requestsJson from '../../../../fixtures/requests.json';
import trucksJson from '../../../../fixtures/trucks.json';
import voucherJson from '../../../../fixtures/voucher.json';
import plannerMatrixJson from '../../../../fixtures/planner-matrix.json';
import plannerScenarioJson from '../../../../fixtures/planner-scenario.json';
import plannerDemoPlanJson from '../../../../fixtures/planner-demo-plan.json';

export const EVENTS = eventsJson as unknown as StockEvent[];
export const REQUESTS = requestsJson as unknown as ResupplyRequest[];
export const TRUCKS = trucksJson as unknown as Truck[];
export const VOUCHER = voucherJson as unknown as Voucher;
export const DASHBOARD = dashboardJson as unknown as DashboardFixture;
export const CONFLICT = conflictJson as unknown as ConflictFixture;
export const CORRIDOR = corridorJson as unknown as Corridor;
/** Prepared spike matrix (2.6K, bundled) + scenario + demo plan fixture. */
export const PLANNER_MATRIX = plannerMatrixJson as unknown as Record<string, unknown>;
export const PLANNER_SCENARIO = plannerScenarioJson as unknown as Record<string, unknown>;
export const PLANNER_DEMO_PLAN = plannerDemoPlanJson as unknown as Record<string, unknown>;
