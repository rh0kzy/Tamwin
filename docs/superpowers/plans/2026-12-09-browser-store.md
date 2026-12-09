# Browser Store Slice 1 Implementation Plan

> **Status: implemented 2026-12-09 (slice 1; later slices superseded
> parts — see root README honest limits). Kept as the design record.**

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace fixture JSON as the ledger's runtime source with a persisted in-browser SQLite (WASM) store seeded from fixtures, with an append-only receipt/issue write path on the Ledger page.

**Architecture:** A `LedgerStore` interface (`apps/web/src/lib/store/ledgerStore.ts`) implemented over sql.js; schema ports the week-1 sync spike's `events`/`stock_levels` tables plus `devices`/`depots`/`items` and append-only triggers. The browser persists DB bytes to IndexedDB after every mutation; Node tests run the same sql.js engine. A React `StoreProvider` feeds the Ledger page; dashboard/other pages stay fixture-based this slice.

**Tech Stack:** Next.js 16 / React 19 / TypeScript, `sql.js` (new sole runtime dep), `node --test` for tests, IndexedDB (hand-rolled, zero deps).

**Spec:** `docs/superpowers/specs/2026-12-09-browser-store-design.md`

## Global Constraints

- Append-only: no UPDATE/DELETE path for stock events in SQL (trigger) or code (M-2).
- Every new user-visible string goes through `apps/web/src/lib/messages.json` with non-empty `fr` and `ar` (`npm run test:i18n` must stay green).
- No silent fallback: store load failure shows an error state, never fake fixture data presented as real.
- Minimal deps: `sql.js` is the only new runtime dependency; explain it in the commit/PR body (here: commit message).
- Sample-data labelling stays on screen (seeded fixtures are still sample data).
- Commit after each task, only when that task's tests pass (user instruction 2026-12-09). Commit messages end with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

- **Reload right after append:** a reasonable clerk expects the event to survive; the store must finish the IndexedDB write before `appendEvent` resolves and the UI updates. Pinned by Task 1 export/import round-trip test and Task 3 browser reload check.
- **Store unavailable (private mode IndexedDB, wasm 404):** expect a visible error, not stale fixture numbers. Pinned by Task 2 error-state code + Task 3 manual check.
- **Double init / double seed** (React StrictMode double-mount, provider remount): expect exactly one seed. Pinned by Task 1 idempotent-seed test and Task 2 init-once guard.
- **Issue larger than on-hand:** spec does not forbid recording it (adjustments exist); ledger records what happened. Pinned by Task 1 test: over-issue append succeeds and replay goes negative — if reviewers want a block, that's a deliberate follow-up, not a silent clamp.
- **Arabic mode with the write form:** labels via dictionary; seeded item names are fixture French strings shown as codes (`<bdi dir="ltr">`), matching today's ledger behaviour. Pinned by Task 2 i18n completeness + build.

---

### Task 1: sql.js LedgerStore core (schema, ULID, seed, replay, append-only)

**Files:**

- Modify: `apps/web/package.json` (add `sql.js` dep, `test:store` script, `postinstall` wasm copy), `apps/web/src/lib/types.ts` (add `expire`, store record types)
- Create: `apps/web/scripts/copy-wasm.mjs`, `apps/web/src/lib/store/ulid.ts`, `apps/web/src/lib/store/schema.ts`, `apps/web/src/lib/store/ledgerStore.ts`, `apps/web/src/lib/store/seed.ts`, `apps/web/src/lib/store/store.test.mjs`
- Modify: `.gitignore` (ignore generated `apps/web/public/sql-wasm.wasm`)

**Interfaces:**

- Consumes: `fixtures/events.json` shape `{id,time,type,item,qtySigned,actor,ref,state}[]` via `apps/web/src/lib/fixtures.ts` (`EVENTS`).
- Produces (exact):
  - `ulid(nowMs: number, rand: () => number): string` and `createUlidGenerator(now: () => number, rand: () => number): () => string` (monotonic within a millisecond).
  - `SCHEMA_SQL: string` in `schema.ts`.
  - Types in `lib/types.ts`: `EventType` gains `'expire'`; `StockEventRecord {id, originDeviceId, depotId, itemId, type, qtySigned, refDoc, actor, occurredAt, recordedAt, note, updatedAt}` (all strings except `qtySigned: number`); `ItemRecord {id, sku, nameFr, nameAr, unit}`; `DepotRecord {id, nameFr, nameAr, wilayaCode}`; `AppendEventInput {depotId, itemId, type, qtySigned, refDoc, actor, occurredAt?, recordedAt?, note?}`; `StoreReplayResult {byType: Record<EventType, number>, byItem: {itemId, itemName, onHand, eventCount}[], grandNet: number, eventCount: number}`.
  - `interface LedgerStore { init(): Promise<void>; appendEvent(input: AppendEventInput): Promise<StockEventRecord>; listEvents(): Promise<StockEventRecord[]>; listItems(): Promise<ItemRecord[]>; listDepots(): Promise<DepotRecord[]>; replay(): Promise<StoreReplayResult>; exportBytes(): Uint8Array; importBytes(bytes: Uint8Array): Promise<void>; close(): void }`
  - `createSqlJsLedgerStore(opts?: {locateWasm?: (file: string) => string; onPersist?: (bytes: Uint8Array) => void | Promise<void>}): Promise<LedgerStore>`
  - `seedFromEvents(store: LedgerStore, events: StockEvent[], deviceId: string): Promise<{depotId: string; itemIdByName: Record<string, string>}>` in `seed.ts` — no-op (returns existing ids) when `stock_events` is non-empty.
  - Replay totals for the current fixture must equal the hand-verified values: byType `{receipt: 550, issue: -457, transfer: -100, adjust: 7}`, `grandNet: 0`, `eventCount: 13`.

- [ ] **Step 1: Write the failing test** — `store.test.mjs` using `node:test` + `assert/strict`, importing `createSqlJsLedgerStore` from `./ledgerStore.ts`, `createUlidGenerator` from `./ulid.ts`, `seedFromEvents` from `./seed.ts`, and `EVENTS` by reading `fixtures/events.json` relative to the test file (same pattern as `replay.test.mjs`). Tests, with exact assertions:

```js
test('seeded replay matches hand-computed fixture totals', …) // seedFromEvents(store, EVENTS, 'device-test'); replay() deep-equals byType {receipt:550, issue:-457, transfer:-100, adjust:7}, grandNet 0, eventCount 13
test('seed is idempotent', …) // seed twice → listEvents().length === 13
test('append-only: raw UPDATE and DELETE are rejected', …) // store exposes no raw SQL; assert via a second store handle? No — assert the trigger by attempting db.run through export/import is out of scope; instead this test lives in ledgerStore internals: expose `__testRunSql` only in test? Decision: test performs UPDATE through a fresh sql.js Database loaded from store.exportBytes() and asserts it throws /append-only/. Same for DELETE.
test('appendEvent + replay reflects the new event', …) // receipt +30 on a seeded item → byType.receipt 580, grandNet 30, eventCount 14
test('over-issue is recorded (replay may go negative)', …) // issue -99999 → grandNet -99999 + prior item total
test('export/import round-trip replays identically', …) // bytes → new store importBytes → replay deep-equal, listEvents ids equal
test('ulid generator is unique and monotonic within one millisecond', …) // 1000 ids, fixed now(), Set size 1000, sorted order equals generation order
test('duplicate event id is rejected', …) // appendEvent with forced id collides → throws (appendEvent accepts optional `id` in input for tests/sync replay; default generated)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/web && npm install sql.js && npm run test:store` (add the script first: `node --test src/lib/store/store.test.mjs`)
Expected: FAIL — cannot find module `./ledgerStore.ts` (and/or `sql.js` types).

- [ ] **Step 3: Implement the store core**

- `ulid.ts`: Crockford base32, 48-bit ms + 80-bit randomness; monotonic counter increment when the clock doesn't advance.
- `schema.ts`: port spike tables (`events`→`stock_events` keeping its columns incl. `kind`? No — slice-1 schema is stock-only: `stock_events(id, origin_device_id, depot_id, item_id, type CHECK IN ('receipt','issue','adjust','transfer','expire'), qty_signed, ref_doc, actor, occurred_at, recorded_at, note, updated_at)`, index on `(occurred_at, id)`, the two RAISE(ABORT) triggers, `stock_levels(depot_id, item_id, on_hand, as_of_event_id)` derived-only, plus `devices(id, name, last_sync_at)`, `depots(id, name_fr, name_ar, wilaya_code, lat, lng)`, `items(id, sku UNIQUE, name_fr, name_ar, unit, category, shelf_life_days, min_stock)`.
- `ledgerStore.ts`: dynamic `import('sql.js')`; `initSqlJs({locateWasm})` where provided, else default (works in Node). Run `SCHEMA_SQL` with `IF NOT EXISTS` semantics (use `CREATE TABLE IF NOT EXISTS` / `CREATE TRIGGER IF NOT EXISTS` — note: SQLite supports `IF NOT EXISTS` for triggers). `appendEvent` runs in a transaction (`BEGIN`/`COMMIT`, rollback on error), inserts with generated-or-provided ULID, sets `recorded_at=occurred_at=now ISO` defaults, rebuilds `stock_levels` rows for the affected item by SUM, then `await onPersist?.(exportBytes())` **before resolving**. `listEvents` ordered by `occurred_at, id`. `replay()` via `SELECT type, SUM(qty_signed) … GROUP BY type` + per-item join for names. `importBytes` replaces the DB, re-applies schema guard, verifies triggers exist by construction (schema is created at init; imported DB came from `exportBytes`).
  - Typing: if `tsc` fails on `sql.js`, add a minimal `declare module 'sql.js'` in `src/lib/store/sqljs.d.ts` (only the surface used: default export `(config?) => Promise<any>`-style factory returning a Database with `run/exec/prepare/getRowsModified/export/close`). No `@types/sql.js` dep unless needed.
- `seed.ts`: one depot (`Blida`, wilaya `09`), one item per distinct fixture `item` name (`sku` = `ITEM-01…` in first-seen order, `nameFr` = fixture name, `nameAr` = same string — documented debt, matches current UI which shows fixture item names in both languages), events mapped: `type` as-is, `qtySigned` as-is, `refDoc=ref`, `actor` as-is, `occurredAt = 2026-12-09T{time}:00+01:00`, `note=''`, ids from a generator seeded with that base time so repeated seeds are deterministic. Wrapped in one transaction; skip entirely if any `stock_events` row exists.
- `scripts/copy-wasm.mjs`: `cpSync(node_modules/sql.js/dist/sql-wasm.wasm → public/sql-wasm.wasm)`, warn-and-exit-0 if source missing. Wire as `postinstall`. Add `apps/web/public/sql-wasm.wasm` to root `.gitignore`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/web && npm run test:store && npm run test:replay && npm run typecheck && npm run lint`
Expected: all PASS (store 8/8, replay 2/2). Note the existing `replay.ts` and its tests are untouched this task.

- [ ] **Step 5: Commit**

```bash
git add apps/web/package.json apps/web/package-lock.json apps/web/scripts/copy-wasm.mjs apps/web/src/lib/types.ts apps/web/src/lib/store .gitignore
git commit -m "feat(web): sql.js LedgerStore core — spike schema, ULID, fixture seed, replay" -m "SQLite WASM behind LedgerStore interface; append-only triggers ported from week-1 sync spike; seed reproduces hand-verified replay totals (+550/-457/-100/+7). sql.js is the only new runtime dep (same engine runs in node --test/CI)." -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 2: Browser persistence + StoreProvider + Ledger write form

**Files:**

- Create: `apps/web/src/lib/store/persist.ts`, `apps/web/src/components/StoreProvider.tsx`
- Modify: `apps/web/src/app/layout.tsx` (wrap with StoreProvider inside LangProvider), `apps/web/src/app/ledger/page.tsx` (read store, add write form), `apps/web/src/lib/messages.json` (new keys, fr+ar), `apps/web/src/lib/i18n.test.mjs` only if it enumerates keys (it checks completeness generically — extend only if needed)

**Interfaces:**

- Consumes: Task 1 `createSqlJsLedgerStore({locateWasm: (f) => '/' + f, onPersist})`, `seedFromEvents`, `EVENTS` fixture as seed input only, `useLang()` (`t(key)`).
- Produces:
  - `persist.ts`: `loadDbBytes(): Promise<Uint8Array | null>`, `saveDbBytes(bytes: Uint8Array): Promise<void>` (IndexedDB `tamwin-store` / object store `kv`, key `db-bytes`; reject with a clear error if IndexedDB unavailable).
  - `StoreProvider` context value: `{ready: boolean, error: string | null, events: StockEventRecord[], items: ItemRecord[], depots: DepotRecord[], replayResult: StoreReplayResult | null, appendEvent(input: AppendEventInput): Promise<void>}` via `useStore()` hook. Init-once via module-level promise + ref guard (StrictMode-safe). Device id: persisted ULID in IndexedDB key `device-id`, generated on first run.
  - Ledger page: when `error` → error panel (`store.error`); when `!ready` → `store.loading`; else table rows mapped from records (time = `occurredAt.slice(11,16)`, item = item name via items lookup, state chip `local` for events recorded this session / `synced` for seeded ones — track seeded ids returned by seed; simplest honest label: seeded = `synced`, newly appended = `local` until sync exists). Replay panel uses `replayResult` (shape already matches current panel fields; `byItem` now carries `itemName`).
  - Write form (`ledger.appendTitle`): type `<select>` receipt/issue, item `<select>` from `items` (`<option>` text in `<bdi dir="ltr">`), qty `<input type="number" min="1" step="1">`, actor text (default `S. Belkadi`), ref text. Submit: validates qty is a positive integer and actor/ref non-empty → else `store.formError` message (role="alert"); computes `qtySigned = type==='receipt' ? qty : -qty`; `await appendEvent(...)`; on success refresh is automatic via provider state set from store after append.

- [ ] **Step 1: Write/extend tests** — `persist.ts` is browser-only (no Node test; covered by Task 3 browser check). Extend `i18n.test.mjs` only if new keys need presence assertions: assert keys `store.loading`, `store.error`, `ledger.appendTitle`, `store.formError`, `form.type`, `form.item`, `form.qty`, `form.actor`, `form.ref`, `form.submit` exist with fr+ar (add to the existing "labels that bypassed the dictionary" test array if that's its pattern; otherwise the generic completeness test suffices — check the file first).

- [ ] **Step 2: Run test to verify it fails** — Run: `cd apps/web && npm run test:i18n` Expected: FAIL on missing keys (before adding them).

- [ ] **Step 3: Implement** — `persist.ts` (raw IndexedDB promise wrapper, ~60 lines), `StoreProvider.tsx` (init: `loadDbBytes` → create store with `locateWasm` + `onPersist: saveDbBytes` → `importBytes` or fresh `init` + `seedFromEvents(store, EVENTS, deviceId)` + initial persist; expose state; `appendEvent` delegates then reloads `events`/`replayResult` from store), Ledger page rewrite of data source + form, `messages.json` keys (FR + AR MSA, same tone as existing), layout wrap. Keep the page's filters/search DesignNotes untouched.

- [ ] **Step 4: Run tests + build**

Run: `cd apps/web && npm run test:store && npm run test:replay && npm run test:i18n && npm run lint && npm run typecheck && npm run build`
Expected: all PASS; build output includes `/sql-wasm.wasm` copied to `public/` by postinstall (verify file exists after `npm install`).

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/store/persist.ts apps/web/src/components/StoreProvider.tsx apps/web/src/app/layout.tsx apps/web/src/app/ledger/page.tsx apps/web/src/lib/messages.json apps/web/src/lib/i18n.test.mjs
git commit -m "feat(web): persist ledger in IndexedDB, Ledger reads store + receipt/issue form" -m "StoreProvider inits sql.js from IndexedDB bytes (seeded once from fixtures), Ledger table/replay now derive from the store, first append-only write path added. Store failures show an error state, never fixture fallback." -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 3: CI wiring, README honesty, end-to-end verification

**Files:**

- Modify: `.github/workflows/ci.yml` (add `npm run test:store` after `test:i18n`), `README.md` (replace "no browser SQLite" honest-limits bullet with slice-1 reality: sql.js+IndexedDB, whole-DB export per write, OPFS later, still no AC-1 product claim until browser-verified; keep "no AC-5" claim)

**Interfaces:**

- Consumes: Tasks 1–2. Produces: green CI including the store test; README describing the store accurately.

- [ ] **Step 1: Wire CI + README** (no new tests; CI command is the test).

- [ ] **Step 2: Run full verification**

Run: `cd apps/web && npm run lint && npm run typecheck && npm run test:replay && npm run test:i18n && npm run test:store && npm run build`, then `python3 -m unittest discover -s spikes/week1-routing/tests -v` from repo root, then `docker compose build` (or at minimum `docker compose config` if Docker unavailable here — report which).
Expected: all PASS; note honestly anything not run.

- [ ] **Step 3: Browser verification (headless Chromium via CDP, system browser; ephemeral script outside the repo)** — `next start` on a scratch port; load `/ledger`; assert seeded 13 events + replay totals; submit receipt +5 via the form; assert totals update (receipt 555); reload page; assert event persists (IndexedDB); reload with network disabled (CDP offline emulation) and assert page still loads from SW + store if achievable — report exactly what was/wasn't proven. Screenshots to /tmp only, not committed.

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/ci.yml README.md
git commit -m "ci+docs: run store tests in CI, README describes slice-1 browser store honestly" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

## Self-review notes

- Spec coverage: schema/seed/replay/append/persist/form/CI/README/browser-check — each design section maps to a task. Dashboard migration, OPFS, CSV, sync, QR, planner are explicitly later slices (design non-goals).
- Type consistency: `AppendEventInput {id?}` optional id is used by Task 1's duplicate test and Task 2's form (form omits it). `StoreReplayResult.byItem[].itemName` is produced in Task 1 and consumed in Task 2's panel.
- Proportion: plan ≈ spec length; code bodies are described, not transcribed, except test assertions with pinned totals.
