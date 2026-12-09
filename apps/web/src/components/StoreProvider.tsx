'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { EVENTS, REQUESTS } from '@/lib/fixtures';
import { createSqlJsLedgerStore, type LedgerStore } from '@/lib/store/ledgerStore';
import {
  appendIfAbsentWithLatestBytes,
  appendWithLatestBytes,
  loadDbBytes,
  loadDeviceId,
  saveDbBytes,
  saveDeviceId,
  withLedgerWriteLock,
} from '@/lib/store/persist';
import { seedFromEvents, seedRequestsFromFixture } from '@/lib/store/seed';
import { createUlidGenerator } from '@/lib/store/ulid';
import type {
  AppendEventInput,
  DepotRecord,
  DropPointRecord,
  ItemRecord,
  RequestLineRecord,
  RequestRecord,
  StockEventRecord,
  StoreReplayResult,
} from '@/lib/types';

export interface StoreContextValue {
  ready: boolean;
  error: string | null;
  events: StockEventRecord[];
  items: ItemRecord[];
  depots: DepotRecord[];
  requests: RequestRecord[];
  requestLines: RequestLineRecord[];
  dropPoints: DropPointRecord[];
  replayResult: StoreReplayResult | null;
  /** Derived from the outbox flag on each event (synced=true only); kept for existing consumers. */
  syncedIds: ReadonlySet<string>;
  deviceId: string;
  appendEvent(input: AppendEventInput): Promise<void>;
  /**
   * Atomic confirm-append for QR scan-back: duplicate check + append
   * run under the cross-tab ledger write lock after reloading the
   * latest persisted bytes, so two tabs confirming the same payload
   * write exactly one event (the loser gets `duplicate`).
   */
  appendEventIfAbsent(
    input: AppendEventInput,
    absent: { eventId?: string; refNote?: string },
  ): Promise<'written' | 'duplicate'>;
  /** Fresh authoritative event list straight from the store (not React
   * state) — used by the QR scan-back duplicate re-check at write time. */
  readEvents(): Promise<StockEventRecord[]>;
  appendEventsBatch(inputs: AppendEventInput[]): Promise<void>;
  upsertItem(item: ItemRecord): Promise<void>;
  /** Atomic items import: one store transaction for the whole batch (any failure rolls back all). */
  upsertItemsBatch(items: ItemRecord[]): Promise<void>;
  markEventsSynced(ids: string[]): Promise<void>;
  refresh(): Promise<void>;
}

const StoreContext = createContext<StoreContextValue | null>(null);

interface InitializedStore {
  store: LedgerStore;
  deviceId: string;
}

// Module-level promise: StrictMode double-mounts must init (and seed) once.
let initPromise: Promise<InitializedStore> | null = null;

async function initStoreOnce(): Promise<InitializedStore> {
  if (!initPromise) {
    initPromise = (async (): Promise<InitializedStore> => {
      try {
        let deviceId = await loadDeviceId();
        if (!deviceId) {
          deviceId = createUlidGenerator(
            () => Date.now(),
            () => Math.random(),
          )();
          await saveDeviceId(deviceId);
        }
        const store = await createSqlJsLedgerStore({
          locateWasm: (file) => `/${file}`,
          onPersist: saveDbBytes,
        });
        await store.init();
        const bytes = await loadDbBytes();
        if (bytes) await store.importBytes(bytes);
        // Fixtures seed a fresh DB once (tagged sample); afterwards every
        // view reads the store. Synced state now comes from the outbox
        // flag (all false until the hub slice marks events synced).
        const seed = await seedFromEvents(store, EVENTS, deviceId);
        await seedRequestsFromFixture(store, REQUESTS, deviceId, seed.depotId);
        return { store, deviceId };
      } catch (err) {
        initPromise = null;
        throw err;
      }
    })();
  }
  return initPromise;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<StockEventRecord[]>([]);
  const [items, setItems] = useState<ItemRecord[]>([]);
  const [depots, setDepots] = useState<DepotRecord[]>([]);
  const [requests, setRequests] = useState<RequestRecord[]>([]);
  const [requestLines, setRequestLines] = useState<RequestLineRecord[]>([]);
  const [dropPoints, setDropPoints] = useState<DropPointRecord[]>([]);
  const [replayResult, setReplayResult] = useState<StoreReplayResult | null>(null);
  const [syncedIds, setSyncedIds] = useState<ReadonlySet<string>>(new Set());
  const [deviceId, setDeviceId] = useState('local-device');
  const storeRef = useRef<LedgerStore | null>(null);
  const deviceIdRef = useRef<string>('local-device');

  const refresh = useCallback(async (): Promise<void> => {
    const store = storeRef.current;
    if (!store) return;
    const [
      nextEvents,
      nextItems,
      nextDepots,
      nextRequests,
      nextLines,
      nextDropPoints,
      nextReplay,
    ] = await Promise.all([
      store.listEvents(),
      store.listItems(),
      store.listDepots(),
      store.listRequests(),
      store.listRequestLines(),
      store.listDropPoints(),
      store.replay(),
    ]);
    setEvents(nextEvents);
    setItems(nextItems);
    setDepots(nextDepots);
    setRequests(nextRequests);
    setRequestLines(nextLines);
    setDropPoints(nextDropPoints);
    setSyncedIds(new Set(nextEvents.filter((e) => e.synced).map((e) => e.id)));
    setReplayResult(nextReplay);
  }, []);

  useEffect(() => {
    let cancelled = false;
    initStoreOnce()
      .then(async (initialized) => {
        if (cancelled) return;
        storeRef.current = initialized.store;
        deviceIdRef.current = initialized.deviceId;
        setDeviceId(initialized.deviceId);
        await refresh();
        if (!cancelled) setReady(true);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const appendEvent = useCallback(
    async (input: AppendEventInput): Promise<void> => {
      const store = storeRef.current;
      if (!store) throw new Error('Store not ready');
      // Cross-tab safe: reload latest persisted bytes inside a Web Lock
      // before appending, so a second open tab cannot overwrite this
      // tab's confirmed events (whole-DB persist is last-writer-wins).
      await appendWithLatestBytes(
        store,
        {
          ...input,
          originDeviceId: input.originDeviceId ?? deviceIdRef.current,
        },
        { loadBytes: loadDbBytes, withLock: withLedgerWriteLock },
      );
      await refresh();
    },
    [refresh],
  );

  const appendEventIfAbsent = useCallback(
    async (
      input: AppendEventInput,
      absent: { eventId?: string; refNote?: string },
    ): Promise<'written' | 'duplicate'> => {
      const store = storeRef.current;
      if (!store) throw new Error('Store not ready');
      // Same cross-tab discipline as appendEvent, plus the duplicate
      // check inside the store transaction while the lock is held.
      const result = await appendIfAbsentWithLatestBytes(
        store,
        {
          ...input,
          originDeviceId: input.originDeviceId ?? deviceIdRef.current,
        },
        absent,
        { loadBytes: loadDbBytes, withLock: withLedgerWriteLock },
      );
      await refresh();
      return result.status;
    },
    [refresh],
  );

  const readEvents = useCallback(async (): Promise<StockEventRecord[]> => {
    const store = storeRef.current;
    if (!store) throw new Error('Store not ready');
    return store.listEvents();
  }, []);

  const appendEventsBatch = useCallback(
    async (inputs: AppendEventInput[]): Promise<void> => {
      const store = storeRef.current;
      if (!store) throw new Error('Store not ready');
      if (inputs.length === 0) return;
      // Same cross-tab discipline as appendEvent: reload latest persisted
      // bytes inside the write lock, then one atomic batch transaction.
      await withLedgerWriteLock(async () => {
        const latest = await loadDbBytes();
        if (latest) await store.importBytes(latest);
        await store.appendEventsBatch(
          inputs.map((input) => ({
            ...input,
            originDeviceId: input.originDeviceId ?? deviceIdRef.current,
          })),
        );
      });
      await refresh();
    },
    [refresh],
  );

  const upsertItem = useCallback(
    async (item: ItemRecord): Promise<void> => {
      const store = storeRef.current;
      if (!store) throw new Error('Store not ready');
      await store.upsertItem(item);
      await refresh();
    },
    [refresh],
  );

  const upsertItemsBatch = useCallback(
    async (items: ItemRecord[]): Promise<void> => {
      const store = storeRef.current;
      if (!store) throw new Error('Store not ready');
      if (items.length === 0) return;
      // Same cross-tab discipline as appendEventsBatch: reload latest
      // persisted bytes inside the write lock, then one atomic batch.
      await withLedgerWriteLock(async () => {
        const latest = await loadDbBytes();
        if (latest) await store.importBytes(latest);
        await store.upsertItemsBatch(items);
      });
      await refresh();
    },
    [refresh],
  );

  const markEventsSynced = useCallback(
    async (ids: string[]): Promise<void> => {
      const store = storeRef.current;
      if (!store || ids.length === 0) return;
      await store.markEventsSynced(ids);
      await refresh();
    },
    [refresh],
  );

  const value: StoreContextValue = {
    ready,
    error,
    events,
    items,
    depots,
    requests,
    requestLines,
    dropPoints,
    replayResult,
    syncedIds,
    deviceId,
    appendEvent,
    appendEventIfAbsent,
    readEvents,
    appendEventsBatch,
    upsertItem,
    upsertItemsBatch,
    markEventsSynced,
    refresh,
  };

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreContextValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside <StoreProvider>');
  return ctx;
}
