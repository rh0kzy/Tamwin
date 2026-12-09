// Pure anti-entropy merge + conflict detection for Tamwin sync events.
//
// Semantics mirror the week-1 sync spike (spikes/week1-sync/run.py):
// - merge is set-union by event id; arrival order never matters;
// - merged order is canonical (occurredAt, id), the spike's hash order;
// - field edits fork when >1 head (edit nobody superseded) of the same
//   (entity, field) carries differing values -> needs_review conflict;
//   same-value forks converge silently; sequential chains never flag.
//
// Conflict fingerprint: FNV-1a 64-bit over entity/field/sorted head ids,
// shared byte-for-byte with the hub (server/store.py) so browsers and the
// hub name the same fork identically. (The spike uses SHA-256; the fork
// rule and record shape are unchanged.)

import type {
  ConflictBranch,
  MergeResult,
  SyncConflict,
  SyncEvent,
  SyncFieldEditEvent,
} from './types.ts';

/** Canonical JSON: object keys sorted recursively, array order preserved.
 * Used for value equality, duplicate-id tie-breaks and test hashes. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = (1n << 64n) - 1n;

/** FNV-1a 64-bit over UTF-8 bytes -> 16 lowercase hex chars (hub parity). */
export function fnv1a64Hex(text: string): string {
  let hash = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & FNV_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

/** Canonical event order: (occurredAt, id), as in the spike/store. */
export function compareEvents(a: SyncEvent, b: SyncEvent): number {
  if (a.occurredAt !== b.occurredAt) return a.occurredAt < b.occurredAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortEvents(events: readonly SyncEvent[]): SyncEvent[] {
  return [...events].sort(compareEvents);
}

/** Ids present in ``remoteIds`` but missing locally, sorted ascending.
 * This is the anti-entropy "missing" set: what local must pull. */
export function diffEvents(
  localIds: Iterable<string>,
  remoteIds: Iterable<string>,
): string[] {
  const local = new Set(localIds);
  const missing = new Set<string>();
  for (const id of remoteIds) {
    if (!local.has(id)) missing.add(id);
  }
  return [...missing].sort();
}

function supersededIds(edit: SyncFieldEditEvent): string[] {
  return [
    ...(edit.supersedesEventId ? [edit.supersedesEventId] : []),
    ...(edit.supersedesEventIds ?? []),
  ];
}

/** Detect same-field forks over an event set (spike rule, see header). */
export function detectConflicts(events: readonly SyncEvent[]): SyncConflict[] {
  const groups = new Map<string, SyncFieldEditEvent[]>();
  for (const event of events) {
    if (event.kind !== 'field_edit') continue;
    const key = `${event.itemId}\u0000${event.field}`;
    const group = groups.get(key);
    if (group) group.push(event);
    else groups.set(key, [event]);
  }

  const conflicts: SyncConflict[] = [];
  for (const key of [...groups.keys()].sort()) {
    const group = groups.get(key) as SyncFieldEditEvent[];
    const { itemId: entityId, field } = group[0];
    const superseded = new Set<string>();
    for (const edit of group) {
      for (const parent of supersededIds(edit)) superseded.add(parent);
    }
    const heads = group.filter((e) => !superseded.has(e.id));
    if (heads.length <= 1) continue;
    const distinctValues = new Set(heads.map((h) => canonicalJson(h.newValue)));
    if (distinctValues.size === 1) continue; // same-value fork: converges

    const headsSorted = [...heads].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const headIds = headsSorted.map((h) => h.id);
    const fingerprint = fnv1a64Hex(`${entityId}\u0000${field}\u0000${headIds.join(',')}`);
    const forkParents = new Set<string>();
    for (const head of headsSorted) {
      forkParents.add(head.supersedesEventId ?? '');
      for (const parent of head.supersedesEventIds ?? []) forkParents.add(parent);
    }
    const branches: ConflictBranch[] = headsSorted.map((h) => ({
      eventId: h.id,
      originDeviceId: h.originDeviceId,
      newValue: h.newValue,
      updatedAt: h.updatedAt,
    }));
    conflicts.push({
      conflictId: `conflict-${fingerprint}`,
      entityId,
      field,
      forkParentIds: [...forkParents].sort(),
      branches,
      status: 'needs_review',
    });
  }
  return conflicts;
}

/** Union two event sets by id and flag forks. Pure and order-independent:
 * mergeEvents(a, b) and mergeEvents(b, a) yield identical merged order and
 * identical conflicts. Duplicate delivery (same id twice) collapses to one
 * event; if two *different* payloads ever share an id (a ULID collision —
 * should not happen), the canonically smaller payload wins so both merge
 * directions still converge. Inputs are never mutated. */
export function mergeEvents(
  local: readonly SyncEvent[],
  remote: readonly SyncEvent[],
): MergeResult {
  const byId = new Map<string, SyncEvent>();
  for (const event of [...local, ...remote]) {
    const existing = byId.get(event.id);
    if (!existing) {
      byId.set(event.id, event);
    } else if (canonicalJson(event) < canonicalJson(existing)) {
      byId.set(event.id, event);
    }
  }
  const merged = sortEvents([...byId.values()]);
  return { merged, conflicts: detectConflicts(merged) };
}
