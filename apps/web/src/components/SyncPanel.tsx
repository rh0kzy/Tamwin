'use client';

import { useState } from 'react';
import { useLang } from '@/lib/i18n';
import { createUlidGenerator } from '@/lib/store/ulid';
import {
  buildResolutionEvent,
  buildResolutionFieldEdit,
  detectConflicts,
  diffEvents,
  fromStoreRecord,
  fromWireEvent,
  toStoreAppendInput,
  toWireEvent,
  type SyncConflict,
  type SyncEvent,
  type SyncFieldEditEvent,
} from '@/lib/sync';
import {
  fetchHubConflicts,
  HUB_URL,
  pullWireEvents,
  pushWireEvents,
  type HubConflict,
} from '@/lib/sync/hubClient';
import { useStore } from './StoreProvider';
import { LAST_SYNC_EVENT, LAST_SYNC_KEY } from './Shell';

/**
 * Sync panel (P0 integration): push queued (unsynced) store events to
 * the hub, mark synced ONLY on server accept/duplicate, then pull and
 * append missing stock events (ids preserved), then show conflicts
 * from the hub + local detectConflicts over stock + pulled field_edits.
 *
 * field_edit persistence decision: the browser store has no field_edit
 * table (P0-B note) — pulled field_edits live only in this panel's
 * state for conflict detection in the current session; a resolution
 * appends the P0-A adjust-marker audit event locally AND pushes a
 * resolution field_edit to the hub, which clears the hub conflict.
 * That suffices for the resolution flow; no new store table in P0.
 */
export default function SyncPanel() {
  const { t } = useLang();
  const {
    ready,
    events,
    items,
    depots,
    deviceId,
    appendEvent,
    appendEventsBatch,
    markEventsSynced,
    refresh,
  } = useStore();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [msgErr, setMsgErr] = useState(false);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [fieldEdits, setFieldEdits] = useState<SyncFieldEditEvent[]>([]);
  const [actor, setActor] = useState('');

  const pendingCount = events.filter((e) => !e.synced).length;

  const showErr = () => {
    setMsg(t('sync.hubUnreachable'));
    setMsgErr(true);
  };

  async function syncNow(): Promise<void> {
    setBusy(true);
    setMsg('');
    setMsgErr(false);
    try {
      const localIds = new Set(events.map((e) => e.id));
      let pushed = 0;
      let duplicated = 0;
      const queued = events.filter((e) => !e.synced);
      for (let i = 0; i < queued.length; i += 500) {
        const batch = queued.slice(i, i + 500);
        const wire = batch.map((e) => toWireEvent(fromStoreRecord(e)));
        const res = await pushWireEvents(wire);
        pushed += res.accepted;
        duplicated += res.duplicates;
        const acked = [...res.acceptedIds, ...res.duplicateIds];
        if (acked.length > 0) await markEventsSynced(acked);
      }

      // Pull (loop on cursor), append missing stock events preserving ids.
      let since = '';
      try {
        since = window.localStorage.getItem('tamwin-sync-cursor') ?? '';
      } catch {
        since = '';
      }
      const pulledFieldEdits: SyncFieldEditEvent[] = [];
      const missingInputs: ReturnType<typeof toStoreAppendInput>[] = [];
      let skippedUnknown = 0;
      const depotIds = new Set(depots.map((d) => d.id));
      const itemIds = new Set(items.map((i) => i.id));
      let hasMore = true;
      let guard = 0;
      while (hasMore && guard < 50) {
        guard += 1;
        const page = await pullWireEvents(since || '0');
        const remoteIds = page.events.map((e) => e.id);
        const missing = new Set(diffEvents(localIds, remoteIds));
        for (const wire of page.events) {
          let ev: SyncEvent;
          try {
            ev = fromWireEvent(wire);
          } catch {
            skippedUnknown += 1;
            continue;
          }
          if (ev.kind === 'field_edit') {
            pulledFieldEdits.push(ev);
            continue;
          }
          if (!missing.has(ev.id)) continue;
          if (
            !depotIds.has(ev.depotId) ||
            !itemIds.has(ev.itemId) ||
            (ev.destDepotId && !depotIds.has(ev.destDepotId))
          ) {
            skippedUnknown += 1;
            continue;
          }
          missingInputs.push(toStoreAppendInput(ev));
        }
        since = page.nextCursor;
        hasMore = page.hasMore;
      }
      // Persist the pull cursor ONLY after the append below completes:
      // if appendEventsBatch throws, the cursor stays put so a retry
      // re-pulls the same pages instead of skipping unappended events.
      if (missingInputs.length > 0) await appendEventsBatch(missingInputs);
      try {
        window.localStorage.setItem('tamwin-sync-cursor', since);
      } catch {
        // cursor loss just re-pulls idempotently next time
      }
      setFieldEdits(pulledFieldEdits);

      // Conflicts: hub list + local detection over stock + pulled edits.
      const hubConflicts: HubConflict[] = await fetchHubConflicts().catch(
        () => [],
      );
      void hubConflicts;
      const localAll: SyncEvent[] = [
        ...events.map((e) => fromStoreRecord(e)),
        ...pulledFieldEdits,
      ];
      const detected = detectConflicts(localAll);
      const byId = new Map<string, SyncConflict>();
      for (const c of detected) byId.set(c.conflictId, c);
      // Hub conflicts are the same forks computed server-side; surface
      // any hub-only ids by folding them into the detected set when the
      // local field_edits include their branches (same event ids).
      for (const hc of hubConflicts) {
        const cid = typeof hc.conflict_id === 'string' ? hc.conflict_id : '';
        if (cid && !byId.has(cid)) {
          const branchesRaw = Array.isArray(hc.branches) ? hc.branches : [];
          const branches = branchesRaw
            .filter(
              (b): b is Record<string, unknown> =>
                typeof b === 'object' && b !== null,
            )
            .map((b) => ({
              eventId: String(b.event_id ?? ''),
              originDeviceId: String(b.origin_device_id ?? ''),
              newValue: b.new_value,
              updatedAt: String(b.updated_at ?? ''),
            }))
            .filter((b) => b.eventId);
          if (branches.length > 0) {
            byId.set(cid, {
              conflictId: cid,
              entityId: String(hc.entity_id ?? ''),
              field: String(hc.field ?? ''),
              forkParentIds: Array.isArray(hc.fork_parent_ids)
                ? hc.fork_parent_ids.map(String)
                : [],
              branches,
              status: 'needs_review',
            });
          }
        }
      }
      setConflicts([...byId.values()]);
      await refresh();
      // Persist last-successful-sync for the topbar pill (accepted
      // push/pull cycle completed above).
      try {
        window.localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
        window.dispatchEvent(new Event(LAST_SYNC_EVENT));
      } catch {
        // topbar simply keeps its previous last-sync value
      }
      setMsg(
        `${t('sync.done')} · ${t('sync.pushed')} ${pushed} · ${t('sync.duplicates')} ${duplicated} · ${t('sync.pulled')} ${missingInputs.length}` +
          (skippedUnknown > 0 ? ` · ${t('sync.skippedUnknown')} ${skippedUnknown}` : ''),
      );
      setMsgErr(false);
    } catch {
      showErr();
    } finally {
      setBusy(false);
    }
  }

  async function resolveConflict(conflict: SyncConflict, choiceEventId: string): Promise<void> {
    setBusy(true);
    setMsg('');
    setMsgErr(false);
    try {
      const nextId = createUlidGenerator(() => Date.now());
      const depot = depots[0];
      const itemKnown = items.some((i) => i.id === conflict.entityId);
      if (depot && itemKnown) {
        const record = buildResolutionEvent(conflict, choiceEventId, actor, {
          id: nextId(),
          originDeviceId: deviceId,
          depotId: depot.id,
        });
        await appendEvent({
          depotId: record.depotId,
          itemId: record.itemId,
          type: record.type,
          qtySigned: record.qtySigned,
          refDoc: record.refDoc,
          actor: record.actor,
          occurredAt: record.occurredAt,
          recordedAt: record.recordedAt,
          note: record.note,
        });
      }
      const edit = buildResolutionFieldEdit(conflict, choiceEventId, actor, {
        id: nextId(),
        originDeviceId: deviceId,
      });
      await pushWireEvents([toWireEvent(edit)]);
      await markEventsSynced([edit.id]);
      setConflicts((prev) => prev.filter((c) => c.conflictId !== conflict.conflictId));
      setMsg(t('sync.resolved'));
      setMsgErr(false);
    } catch {
      showErr();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="section no-print" style={{ marginTop: 14 }}>
      <div className="sec-head">
        <h2>{t('sync.title')}</h2>
      </div>
      <p style={{ fontSize: 13 }}>
        {t('sync.hint')} ·{' '}
        <span className="num" dir="ltr">{pendingCount}</span> {t('sync.pending')}
      </p>
      <details style={{ marginBottom: 10 }}>
        <summary style={{ fontSize: 13, fontWeight: 700, cursor: 'pointer', minHeight: 44, display: 'flex', alignItems: 'center' }}>
          {t('sync.localServer')}
        </summary>
        <bdi dir="ltr">{HUB_URL}</bdi>
      </details>
      <label
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          fontWeight: 700,
          fontSize: 13,
          maxWidth: 320,
          marginBottom: 10,
        }}
      >
        {t('sync.actor')}
        <input
          name="syncActor"
          autoComplete="off"
          spellCheck={false}
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          style={{
            minHeight: 44,
            padding: '9px 10px',
            border: '1px solid var(--line)',
            borderRadius: 8,
            background: 'var(--surface)',
            color: 'var(--ink)',
            font: 'inherit',
            fontSize: 14,
          }}
        />
      </label>
      <button
        type="button"
        className="btn primary"
        disabled={busy || !ready}
        onClick={() => void syncNow()}
      >
        {t('sync.now')}
      </button>
      {msg ? (
        <p
          style={{ fontSize: 13, fontWeight: 800, marginTop: 10 }}
          role={msgErr ? 'alert' : 'status'}
        >
          {msg}
        </p>
      ) : null}
      {conflicts.map((c) => (
        <div
          key={c.conflictId}
          style={{
            marginTop: 12,
            border: '1px solid var(--line)',
            borderRadius: 8,
            padding: 12,
          }}
          role="alert"
        >
          <p style={{ fontWeight: 800, marginTop: 0 }}>
            {t('sync.conflictTitle')} · <bdi dir="ltr">{c.field}</bdi> ·{' '}
            <bdi dir="ltr">{c.conflictId}</bdi>
          </p>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {c.branches.map((b, idx) => (
              <div
                key={b.eventId}
                style={{
                  flex: '1 1 220px',
                  border: '1px solid var(--line)',
                  borderRadius: 8,
                  padding: 10,
                }}
              >
                <p style={{ fontWeight: 700, marginTop: 0 }}>
                  {idx === 0 ? t('conf.appA') : t('conf.appB')}
                </p>
                <p style={{ fontSize: 13, margin: '4px 0' }}>
                  <bdi dir="ltr">{String(
                    typeof b.newValue === 'object'
                      ? JSON.stringify(b.newValue)
                      : (b.newValue ?? '—'),
                  )}</bdi>
                </p>
                <p style={{ fontSize: 12, color: 'var(--muted)', margin: '4px 0' }}>
                  <bdi dir="ltr">{b.originDeviceId}</bdi> ·{' '}
                  <bdi dir="ltr">{b.updatedAt}</bdi>
                </p>
                <button
                  type="button"
                  className="btn primary sm"
                  disabled={busy}
                  onClick={() => void resolveConflict(c, b.eventId)}
                >
                  {idx === 0 ? t('conf.pickA') : t('conf.pickB')}
                </button>
              </div>
            ))}
          </div>
        </div>
      ))}
      {fieldEdits.length > 0 ? (
        <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 10 }}>
          {t('sync.fieldEditsSession')} ({fieldEdits.length})
        </p>
      ) : null}
    </div>
  );
}
