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
import conflictJson from '../../../../fixtures/conflict.json';
import corridorJson from '../../../../fixtures/corridor.json';
import dashboardJson from '../../../../fixtures/dashboard.json';
import eventsJson from '../../../../fixtures/events.json';
import requestsJson from '../../../../fixtures/requests.json';
import trucksJson from '../../../../fixtures/trucks.json';
import voucherJson from '../../../../fixtures/voucher.json';

export const EVENTS = eventsJson as unknown as StockEvent[];
export const REQUESTS = requestsJson as unknown as ResupplyRequest[];
export const TRUCKS = trucksJson as unknown as Truck[];
export const VOUCHER = voucherJson as unknown as Voucher;
export const DASHBOARD = dashboardJson as unknown as DashboardFixture;
export const CONFLICT = conflictJson as unknown as ConflictFixture;
export const CORRIDOR = corridorJson as unknown as Corridor;
