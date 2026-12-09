// Scan-back confirmation guard (P0 integration, Reviewer blocker fix).
//
// Defect fixed: rapid double-click on "Confirmer" double-wrote the same
// scanned payload because (1) the button stayed enabled during the async
// append and (2) the duplicate re-check read stale React state
// (`pending`/`events` from render), so the second overlapping call could
// not abort.
//
// Three protections, in order:
// 1. In-flight guard (`createSubmitGuard`): a second confirm entry for
//    the same payload while the first is still appending is a no-op
//    (`busy`) — it never reaches the store.
// 2. Device-local scanned-ids short-circuit (shared localStorage).
// 3. Authoritative store check at write time. Preferred path
//    (`appendIfAbsent`, T3 cross-tab fix): the store checks for the
//    payload event_id / `qr-scan:<event_id>` note and appends inside
//    ONE transaction, and the provider holds the cross-tab ledger
//    Web Lock across reload+check+append+persist — so two TABS
//    confirming the same payload concurrently write exactly 1 event
//    (each tab has its own in-flight guard, so guard 1 cannot help
//    across tabs; only the locked atomic path can). Fallback path
//    (no `appendIfAbsent` dep): fresh `listEvents` re-read + append,
//    which is single-tab safe only.
//
// Pure of React/DOM: the voucher page supplies append/list/item deps.
// Unit-tested in qr.test.mjs (double-submit = exactly 1 append).

import type { AppendEventInput } from '../types.ts';
import type { QrPayloadV1 } from './payload.ts';

export interface SubmitGuard {
  tryEnter(key: string): boolean;
  exit(key: string): void;
}

/** Ref-style in-flight guard: one payload key at a time. */
export function createSubmitGuard(): SubmitGuard {
  let inFlight: string | null = null;
  return {
    tryEnter(key: string): boolean {
      if (inFlight !== null) return false;
      inFlight = key;
      return true;
    },
    exit(key: string): void {
      if (inFlight === key) inFlight = null;
    },
  };
}

export interface ConfirmDeps {
  /** Append one event to the store (fallback write path). */
  appendEvent(input: AppendEventInput): Promise<unknown>;
  /**
   * Preferred atomic write path (T3): check `absent` (payload event
   * id / `qr-scan:<event_id>` note) and append in one store
   * transaction under the provider's cross-tab lock. When provided
   * it supersedes the listEvents+append fallback below.
   */
  appendIfAbsent?: (
    input: AppendEventInput,
    absent: { eventId: string; refNote: string },
  ) => Promise<'written' | 'duplicate'>;
  /** Fresh authoritative event list (direct store read, NOT React state). */
  listEvents(): Promise<readonly { id: string; note?: string }[]>;
  /** Resolve payload sku -> store item id, or null when unknown. */
  resolveItemId(sku: string): string | null;
  /** Depot the scanned movement is booked against. */
  depotId: string;
  actor: string;
  /** Device-local scanned ids (best-effort guard, checked first). */
  scannedIds?: () => readonly string[];
  recordScanned?: (eventId: string) => void;
  guard: SubmitGuard;
}

export type ConfirmResult =
  | { status: 'written' }
  | { status: 'busy' }
  | { status: 'duplicate' }
  | { status: 'unknown-sku' }
  | { status: 'transfer-unsupported' };

export async function confirmScannedPayload(
  payload: QrPayloadV1,
  deps: ConfirmDeps,
): Promise<ConfirmResult> {
  if (!deps.guard.tryEnter(payload.event_id)) return { status: 'busy' };
  try {
    if (payload.type === 'transfer') return { status: 'transfer-unsupported' };
    const itemId = deps.resolveItemId(payload.sku);
    if (!itemId) return { status: 'unknown-sku' };
    // Device-local short-circuit before touching the store lock.
    if (deps.scannedIds?.().includes(payload.event_id)) return { status: 'duplicate' };
    const input: AppendEventInput = {
      depotId: deps.depotId,
      itemId,
      type: payload.type,
      qtySigned: payload.qty,
      refDoc: payload.ref_doc,
      actor: deps.actor.trim() || payload.device_id,
      occurredAt: payload.issued_at,
      note: `qr-scan:${payload.event_id}`,
    };
    if (deps.appendIfAbsent) {
      // Atomic path: store transaction + cross-tab lock held by the
      // provider across reload+check+append+persist.
      const outcome = await deps.appendIfAbsent(input, {
        eventId: payload.event_id,
        refNote: `qr-scan:${payload.event_id}`,
      });
      if (outcome === 'duplicate') return { status: 'duplicate' };
    } else {
      // Fallback: fresh re-check immediately before writing.
      const fresh = await deps.listEvents();
      const duplicate =
        fresh.some((e) => e.id === payload.event_id) ||
        fresh.some((e) => e.note === `qr-scan:${payload.event_id}`);
      if (duplicate) return { status: 'duplicate' };
      await deps.appendEvent(input);
    }
    deps.recordScanned?.(payload.event_id);
    return { status: 'written' };
  } finally {
    deps.guard.exit(payload.event_id);
  }
}
