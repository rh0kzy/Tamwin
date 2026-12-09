// Scan-back confirmation guard (P0 integration, Reviewer blocker fix).
//
// Defect fixed: rapid double-click on "Confirmer" double-wrote the same
// scanned payload because (1) the button stayed enabled during the async
// append and (2) the duplicate re-check read stale React state
// (`pending`/`events` from render), so the second overlapping call could
// not abort.
//
// Two independent protections, both required:
// 1. In-flight guard (`createSubmitGuard`): a second confirm entry for
//    the same payload while the first is still appending is a no-op
//    (`busy`) — it never reaches the store.
// 2. Fresh re-check at write time: immediately before appending we
//    re-read the authoritative store event list (`listEvents`, not React
//    state) and abort as `duplicate` if the payload event_id or a
//    `qr-scan:<event_id>` note is already present (sequential re-scan).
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
  /** Append one event to the store (authoritative write path). */
  appendEvent(input: AppendEventInput): Promise<unknown>;
  /** Fresh authoritative event list (direct store read, NOT React state). */
  listEvents(): Promise<readonly { id: string; note?: string }[]>;
  /** Resolve payload sku -> store item id, or null when unknown. */
  resolveItemId(sku: string): string | null;
  /** Depot the scanned movement is booked against. */
  depotId: string;
  actor: string;
  /** Device-local scanned ids (best-effort third guard, as before). */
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
    // Fresh re-check immediately before writing (authoritative list).
    const fresh = await deps.listEvents();
    const duplicate =
      fresh.some((e) => e.id === payload.event_id) ||
      fresh.some((e) => e.note === `qr-scan:${payload.event_id}`) ||
      (deps.scannedIds?.().includes(payload.event_id) ?? false);
    if (duplicate) return { status: 'duplicate' };
    await deps.appendEvent({
      depotId: deps.depotId,
      itemId,
      type: payload.type,
      qtySigned: payload.qty,
      refDoc: payload.ref_doc,
      actor: deps.actor.trim() || payload.device_id,
      occurredAt: payload.issued_at,
      note: `qr-scan:${payload.event_id}`,
    });
    deps.recordScanned?.(payload.event_id);
    return { status: 'written' };
  } finally {
    deps.guard.exit(payload.event_id);
  }
}
