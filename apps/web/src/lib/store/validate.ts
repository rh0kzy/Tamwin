import type { AppendEventInput, EventType } from '../types.ts';

/**
 * Form-path validation for new ledger events (P0 rollout).
 *
 * Rule chosen for insufficient stock: BLOCK at the form. Issue, transfer
 * and expire are physical outflows — if the requested magnitude exceeds
 * the item's current on-hand (store replay), the form refuses to append.
 * Adjustments are book corrections (signed delta, may be negative) and
 * receipts only add stock, so both are exempt from the outflow block.
 *
 * This guard lives at the UI/form layer on purpose: the store itself
 * still records imported/seeded history exactly as-is (the fixture seed
 * legitimately replays one item negative), and append-only truth (M-2)
 * means replay must never reject a historical event. New clerk entries
 * go through here; the hub/import paths do not.
 */

export type AppendValidationCode =
  | 'qty'
  | 'insufficient'
  | 'actor'
  | 'ref'
  | 'reason'
  | 'item'
  | 'depot'
  | 'dest';

export type AppendValidation =
  | { ok: true; qtySigned: number }
  | { ok: false; code: AppendValidationCode };

export interface AppendValidationInput {
  type: EventType;
  /** Unsigned magnitude for receipt/issue/transfer/expire; signed delta for adjust. */
  qty: number;
  /** Current on-hand for the depot+item (store replay), used by the outflow block. */
  onHand: number;
  actor: string;
  refDoc: string;
  /** Reason/motif — required for adjust and expire. */
  note?: string;
  itemExists: boolean;
  depotExists: boolean;
  /** Source depot id (S-6): transfer destination must differ from it. */
  sourceDepotId?: string;
  /** Transfer destination depot id (required iff type==='transfer'). */
  destDepotId?: string | null;
  destDepotExists?: boolean;
}

const OUTFLOW_TYPES: ReadonlySet<EventType> = new Set(['issue', 'transfer', 'expire']);

export function validateAppendInput(input: AppendValidationInput): AppendValidation {
  if (!input.depotExists) return { ok: false, code: 'depot' };
  // S-6: transfers need an existing destination different from the source;
  // other types must not carry a destination.
  if (input.type === 'transfer') {
    if (!input.destDepotId || input.destDepotExists === false) return { ok: false, code: 'dest' };
    if (input.sourceDepotId && input.destDepotId === input.sourceDepotId)
      return { ok: false, code: 'dest' };
  } else if (input.destDepotId) {
    return { ok: false, code: 'dest' };
  }
  if (!input.itemExists) return { ok: false, code: 'item' };
  if (input.actor.trim() === '') return { ok: false, code: 'actor' };
  if (input.refDoc.trim() === '') return { ok: false, code: 'ref' };
  if (!Number.isInteger(input.qty)) return { ok: false, code: 'qty' };

  if (input.type === 'adjust') {
    if (input.qty === 0) return { ok: false, code: 'qty' };
    if ((input.note ?? '').trim() === '') return { ok: false, code: 'reason' };
    return { ok: true, qtySigned: input.qty };
  }

  if (input.qty <= 0) return { ok: false, code: 'qty' };
  if (input.type === 'expire' && (input.note ?? '').trim() === '') {
    return { ok: false, code: 'reason' };
  }
  if (OUTFLOW_TYPES.has(input.type) && input.qty > input.onHand) {
    return { ok: false, code: 'insufficient' };
  }
  return {
    ok: true,
    qtySigned: input.type === 'receipt' ? input.qty : -input.qty,
  };
}

/**
 * Conflict-card resolution (spec D-1) as a ledger marker: an `adjust`
 * event with qtySigned 0, ref = the conflict reference, note naming the
 * kept side. Zero moves no stock — the picked version's stock delta is
 * not invented from the fixture card text (which was never recorded in
 * the ledger); the decision itself is what must land in the ledger.
 * Append-only: nothing is edited or deleted, ever.
 */
export function buildConflictResolution(input: {
  picked: 'A' | 'B';
  reference: string;
  depotId: string;
  itemId: string;
  actor: string;
}): AppendEventInput {
  return {
    depotId: input.depotId,
    itemId: input.itemId,
    type: 'adjust',
    qtySigned: 0,
    refDoc: input.reference,
    actor: input.actor,
    note: `conflict-resolution:keep-${input.picked}`,
  };
}
