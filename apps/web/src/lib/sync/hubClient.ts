// Hub client (P0 integration): fetch wrapper around the FastAPI hub.
//
// Hub URL comes from NEXT_PUBLIC_TAMWIN_HUB_URL (default
// http://localhost:8000). The hub is a no-auth research prototype —
// this client never marks events synced except on explicit server
// accept/duplicate ids returned by POST /sync/push.

import type { WireSyncEvent } from './types.ts';

export const HUB_URL: string =
  process.env.NEXT_PUBLIC_TAMWIN_HUB_URL?.replace(/\/$/, '') ||
  'http://localhost:8000';

export interface PushResult {
  accepted: number;
  duplicates: number;
  acceptedIds: string[];
  duplicateIds: string[];
  conflicts: unknown[];
}

export interface PullResult {
  events: WireSyncEvent[];
  nextCursor: string;
  hasMore: boolean;
}

async function hubFetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${HUB_URL}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
}

export async function pushWireEvents(events: WireSyncEvent[]): Promise<PushResult> {
  const res = await hubFetch('/sync/push', {
    method: 'POST',
    body: JSON.stringify({ events }),
  });
  if (!res.ok) throw new Error(`hub push failed: ${res.status}`);
  const body = (await res.json()) as {
    accepted?: number;
    duplicates?: number;
    accepted_ids?: string[];
    duplicate_ids?: string[];
    conflicts?: unknown[];
  };
  return {
    accepted: body.accepted ?? 0,
    duplicates: body.duplicates ?? 0,
    acceptedIds: body.accepted_ids ?? [],
    duplicateIds: body.duplicate_ids ?? [],
    conflicts: body.conflicts ?? [],
  };
}

export async function pullWireEvents(
  since: string,
  limit = 500,
): Promise<PullResult> {
  const res = await hubFetch(
    `/sync/pull?since=${encodeURIComponent(since)}&limit=${limit}`,
  );
  if (!res.ok) throw new Error(`hub pull failed: ${res.status}`);
  const body = (await res.json()) as {
    events?: WireSyncEvent[];
    next_cursor?: string;
    has_more?: boolean;
  };
  return {
    events: body.events ?? [],
    nextCursor: body.next_cursor ?? since,
    hasMore: body.has_more ?? false,
  };
}

export interface HubConflict {
  conflict_id?: string;
  [key: string]: unknown;
}

export async function fetchHubConflicts(): Promise<HubConflict[]> {
  const res = await hubFetch('/sync/conflicts');
  if (!res.ok) throw new Error(`hub conflicts failed: ${res.status}`);
  const body = (await res.json()) as { conflicts?: HubConflict[] };
  return body.conflicts ?? [];
}

export async function checkHubHealth(): Promise<boolean> {
  try {
    const res = await hubFetch('/health');
    return res.ok;
  } catch {
    return false;
  }
}

/** POST /plan — returns the planner result (FEASIBLE) or throws PlanError
 * carrying the honest INFEASIBLE payload / status for the UI. */
export class PlanRequestError extends Error {
  readonly status: number;
  readonly payload: unknown;
  constructor(status: number, payload: unknown) {
    super(`plan failed: ${status}`);
    this.name = 'PlanRequestError';
    this.status = status;
    this.payload = payload;
  }
}

export async function postPlan(body: unknown): Promise<Record<string, unknown>> {
  const res = await hubFetch('/plan', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const payload: unknown = await res.json().catch(() => ({}));
  if (!res.ok) throw new PlanRequestError(res.status, payload);
  return payload as Record<string, unknown>;
}
