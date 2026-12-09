// Resolution builders. A conflict is resolved by a human choosing one branch;
// the decision itself becomes an append-only event (never an edit).
//
// Two payloads, because the two stores hold different things today:
// - buildResolutionEvent: a zero-quantity `adjust` row in the exact
//   StockEventRecord shape of the slice-1 browser store
//   (apps/web/src/lib/store/schema.ts stock_events), appendable via
//   LedgerStore.appendEvent / appendEventsBatch. It changes no stock
//   (qtySigned 0) and records the choice in refDoc/note for audit.
// - buildResolutionFieldEdit: a field_edit sync envelope superseding every
//   fork head with the chosen value. Pushed to the hub (or merged peer to
//   peer) it clears the conflict. The slice-1 store has no field_edit table
//   yet, so this envelope lives in the sync layer until the store grows one
//   (integration need, see server/README).
//
// Both builders are pure: id/timestamps are injected via options.

import type { StockEventRecord } from '../types.ts';
import type {
  ResolutionOptions,
  ResolutionStockOptions,
  SyncConflict,
  SyncFieldEditEvent,
} from './types.ts';

function chosenBranch(conflict: SyncConflict, choiceEventId: string) {
  const branch = conflict.branches.find((b) => b.eventId === choiceEventId);
  if (!branch) {
    throw new Error(
      `unknown resolution choice ${choiceEventId} for ${conflict.conflictId}: ` +
        `branches are ${conflict.branches.map((b) => b.eventId).join(', ')}`,
    );
  }
  return branch;
}

function requireActor(actor: string): void {
  if (!actor.trim()) throw new Error('resolution actor must not be blank');
}

/** Store-appendable audit row (exact StockEventRecord shape, qty 0). */
export function buildResolutionEvent(
  conflict: SyncConflict,
  choiceEventId: string,
  actor: string,
  opts: ResolutionStockOptions,
): StockEventRecord {
  requireActor(actor);
  const branch = chosenBranch(conflict, choiceEventId);
  const at = opts.at ?? new Date().toISOString();
  const rejected = conflict.branches
    .filter((b) => b.eventId !== choiceEventId)
    .map((b) => b.eventId)
    .join(', ');
  return {
    id: opts.id,
    originDeviceId: opts.originDeviceId,
    depotId: opts.depotId,
    itemId: conflict.entityId,
    type: 'adjust',
    qtySigned: 0,
    refDoc: conflict.conflictId,
    actor,
    occurredAt: at,
    recordedAt: at,
    note:
      `Sync resolution for ${conflict.conflictId} on ${conflict.entityId}.${conflict.field}: ` +
      `chose ${choiceEventId} = ${JSON.stringify(branch.newValue)}` +
      (rejected ? ` (rejected: ${rejected})` : ''),
    updatedAt: at,
  };
}

/** Field-edit envelope that clears the fork on the hub / peers: supersedes
 * every head and carries the chosen branch's value (deep-copied). */
export function buildResolutionFieldEdit(
  conflict: SyncConflict,
  choiceEventId: string,
  actor: string,
  opts: ResolutionOptions,
): SyncFieldEditEvent {
  requireActor(actor);
  const branch = chosenBranch(conflict, choiceEventId);
  const at = opts.at ?? new Date().toISOString();
  const headIds = conflict.branches.map((b) => b.eventId).sort();
  return {
    kind: 'field_edit',
    id: opts.id,
    originDeviceId: opts.originDeviceId,
    updatedAt: at,
    itemId: conflict.entityId,
    field: conflict.field,
    newValue: JSON.parse(JSON.stringify(branch.newValue)) as unknown,
    supersedesEventId: choiceEventId,
    supersedesEventIds: headIds,
    refDoc: conflict.conflictId,
    actor,
    occurredAt: at,
    recordedAt: at,
    note: `Fork resolution: chose ${choiceEventId}, superseding ${headIds.join(', ')}`,
  };
}
