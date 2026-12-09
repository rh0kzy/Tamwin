# Tamwin browser store (slice 1) — design

> **Status: implemented 2026-12-09 (slice 1; later slices superseded
> parts — see root README honest limits). Kept as the design record.**

**Date:** 2026-12-09 · **Status:** approved by go-ahead ("Go ahead start and
commit everytime u finish something", following the 2026-12-09 gap audit
`tamwin-project-gap-audit`) · **Spec:** `docs/v1-spec.md` M-1, M-2

## Intent and why

The scaffold is fixture-only: a clerk cannot record stock, nothing persists
except the language preference, and AC-1/AC-2 cannot be claimed. Slice 1
replaces fixture JSON as the ledger source of truth with a real local
SQLite store in the browser, seeded from the existing fixtures, and adds
the first write path (receipt/issue) so the Ledger page reads and appends
real events. Everything else (planner, sync hub, QR, CSV) builds on this.

## Goals / non-goals / anti-goals

Goals:

- SQLite (WASM) in the browser, persisted across reloads, offline.
- Schema ports the proven week-1 sync spike (`spikes/week1-sync/run.py`)
  for the ledger core, extended with the spec's `expire` event type.
- Append-only enforced in the DB (trigger rejects UPDATE/DELETE), no
  edit/delete path in code (M-2).
- Seed-once from `fixtures/events.json` so today's screens show the same
  numbers, now derived from the store by replay.
- `LedgerStore` interface so the engine can be swapped later
  (sql.js → `@sqlite.org/sqlite-wasm`/OPFS) without UI changes.
- Tests run the real SQL engine in Node (`node --test`, like the existing
  replay/i18n tests) and in CI.

Non-goals (later slices, already in the audit order):

- Sync transport / hub ingest (M-5), conflict resolution writing events.
- Planner integration (M-4), real map, QR generation/scan (D-4).
- CSV import/export + SQLite backup file (M-6/AC-6) — but the store must
  expose export/import of DB bytes so that slice is trivial later.
- Master-data UI (depots/items CRUD), auth/RBAC (out of scope in spec).

Anti-goals: no silent fallback that pretends persistence works when it
doesn't; no stock-editing path; no framework migration.

## Constraints

- Existing stack only where possible: Next.js 16 App Router, React 19,
  TypeScript, Node ≥20 tests via `node --test` with type stripping.
- Minimal deps (project rule so far: Next/React/TS only). One new runtime
  dep is justified here: `sql.js` (SQLite compiled to WASM). If install is
  impossible in this environment, stop and report instead of faking it.
- Offline-first honest labelling stays: UI keeps the sample/prototype
  strip; seeded fixture data is still sample data, now stored locally.
- Service worker already caches the shell; the store lives in IndexedDB,
  which the SW does not manage — reload-offline must be verified in a real
  browser, not assumed.

## Approaches considered

### A. sql.js + IndexedDB persistence behind a `LedgerStore` interface (picked)

`sql.js` loads SQLite WASM in-memory; after each write transaction we
export the DB bytes and save them to IndexedDB; on boot we load bytes (or
start empty + seed). Same engine in Node tests and browser, so schema,
triggers, seed and replay are genuinely tested in CI. No
COOP/COEP/cross-origin-isolation requirement, no OPFS worker plumbing.
Trade-off: whole-DB export per write batch is O(DB size) — fine at
single-depot v1 scale (thousands of events), documented as the known
limit; the interface is the seam for the OPFS migration.

### B. `@sqlite.org/sqlite-wasm` with OPFS VFS (deferred)

The official modern path and the spec's long-term shape: real on-disk
SQLite in OPFS, no whole-DB cloning. Trade-offs: OPFS sync access needs
cross-origin isolation (SAB → COOP/COEP headers), WASM asset/worker
plumbing in Next.js is fiddly, and the engine doesn't run under plain
`node --test`, so CI would test a different engine than production.
Deferred to a later slice behind the same interface.

### C. Raw IndexedDB (no SQL) (rejected)

Fastest to ship, but diverges from the proven spike schema/anti-entropy
SQL, makes the M-6 "CSV + SQLite backup" export awkward (no real SQLite
file), and re-implements what SQLite already gives us. Rejected.

## Design

### Store interface (`apps/web/src/lib/store/`)

- `schema.ts` — `SCHEMA_SQL`: tables `devices`, `depots`, `items`,
  `stock_events`, `stock_levels` (derived, local-only), plus the
  append-only triggers (abort on UPDATE/DELETE of `stock_events`).
  Columns follow the spike + spec §5 for these entities:
  `stock_events(id ULID PK, origin_device_id, depot_id, item_id, type,
  qty_signed, ref_doc, actor, occurred_at, recorded_at, note, updated_at)`.
  Event types: `receipt|issue|adjust|transfer|expire` (adds `expire`,
  missing today). `stock_levels(depot_id, item_id, on_hand, as_of_event_id)`
  is rebuilt by replay, never synced, never edited directly.
- `ulid.ts` — ULID generator (time-ordered, Crockford base32), injected
  clock + randomness so tests are deterministic where needed.
- `ledgerStore.ts` — `LedgerStore` interface:
  `init()`, `seedIfEmpty(seed)`, `appendEvent(input)`,
  `listEvents()`, `replay()` (by type/item, same shape as `replay.ts`),
  `exportBytes()`, `importBytes(bytes)`, `close()`.
  `SqlJsLedgerStore` implements it over sql.js; every mutation runs in a
  transaction and then invokes an optional `onPersist(bytes)` callback.
- `persist.ts` — browser-only IndexedDB adapter (zero deps, small
  promise wrapper): `loadDbBytes()`, `saveDbBytes(bytes)`. Node tests
  don't import it.
- `seed.ts` — maps `fixtures/events.json` (+ a single sample depot/item
  set derived from the fixture item names) into store rows, mapped to
  spec event types. Deterministic IDs/timestamps derived from fixture
  order so replay totals match today's hand-verified numbers
  (+550 / −457 / −100 / +7, net 0).

### Engine loading

- `sql.js` WASM locate: in the browser, serve the `.wasm` from
  `public/` (copied at build) or resolve via the package path — whichever
  `npm run build` + `next start` proves works offline from the SW cache.
  In Node tests, load from `node_modules/sql.js/dist/` directly.
  The build must include the wasm in the Docker image (same Dockerfile,
  no new step expected beyond `npm ci`).

### UI integration (minimal, honest)

- New client component/provider `StoreProvider` that inits the store
  (loading bytes from IndexedDB → seed if empty), exposes
  `events`, `replayResult`, `appendEvent`, and a `ready` flag.
- Ledger page: reads from the store once ready (fixture import remains
  only as seed data, no longer the runtime source). A small
  "record receipt / issue" form (item select from seeded items, qty,
  ref, actor) appends an event; the list and replay panel update from
  the store. Errors surface visibly (no silent fallback to fixture data
  on store failure — show an error state instead).
- Dashboard/other pages stay fixture-based in this slice except where
  they already read `EVENTS` for recent movements — Ledger first;
  migration of the remaining pages is a follow-up commit in this slice
  only if trivial (same provider), otherwise listed as next step.
- i18n: any new visible string goes through `messages.json` FR+AR
  (existing guard test must stay green).

### Tests (TDD)

- `store.test.mjs` (Node, real sql.js engine):
  schema creates tables; insert+replay reproduces fixture totals per
  type and per item; UPDATE/DELETE on `stock_events` rejected;
  duplicate ULID rejected; seed is idempotent (second seed = no-op,
  event count unchanged); `exportBytes→importBytes` round-trip replays
  identically (previews AC-6/AC-2); append after import keeps totals.
- Existing `replay.test.mjs` / `i18n.test.mjs`, `lint`, `typecheck`,
  `build` stay green; CI gains `npm run test:store`.
- Browser verification (manual/agent-driven, reported honestly):
  `next start`, Chromium headless CDP like prior reviews — seed on
  first load, append a receipt, reload, event + totals survive;
  airplane-mode reload from SW + IndexedDB (best effort, labelled).

## Commits (user instruction: commit every finished thing)

1. This design doc.
2. Implementation plan (`docs/superpowers/plans/…`).
3. Red tests + `sql.js` dependency.
4. Store core (schema/ulid/seed/replay) green.
5. Browser persistence + Ledger integration + write form.
6. CI wiring + verification fixes.
Each commit builds/tests green before the next (except the intentional
red-types commit, which is tests-only and labelled).

## Risks / open calls (builder's calls, correctable)

- sql.js is asm.js-era upstream but still the simplest Node-testable
  SQLite WASM; if its typings/wasm hurt Next build, fallback is
  wa-sqlite behind the same interface — decision recorded at build time.
- Whole-DB export per write: acceptable now, revisit at OPFS slice.
- `offical` OPFS path needs COOP/COEP — explicitly not this slice.
- Actor identity: a text input defaulting to the fixture clerk name;
  device identity: a generated ULID persisted in IndexedDB on first run.
