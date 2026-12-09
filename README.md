# Tamwin (تموين)

Open-source, offline-first execution layer for depot stock and resupply work.
Arabic and French first, runs on one ordinary laptop with no internet, and every
stock figure can be replayed from an append-only event ledger.

**Status: week-1 spikes PASS (sync `9504781`, routing `d177d2a`, both
Reviewer-PASS scoped); app scaffold added 9 Dec 2026.** `apps/web` is a
Next.js (App Router, TypeScript) scaffold that builds and serves the five
design views — Dashboard, Stock ledger, Requests+Planner, Voucher, and the
Conflict card as a modal — with a real AR/FR toggle (`dir`/`lang` flip,
sidebar switches side in Arabic, map/numbers/codes never mirrored) and
data visibly labelled sample/prototype on every screen. The Ledger is
backed by a real in-browser SQLite store (sql.js WASM, persisted in
IndexedDB, seeded once from fixtures) with a receipt/issue form; the
requests/voucher/sync views are store/hub-backed (see honest limits below).
`server/` is the optional FastAPI hub (sync push/pull/conflicts + `POST /plan` planner on a prepared matrix, CORS for localhost dev origins only, no auth). The design baseline in
[`design/tamwin-ui.html`](design/tamwin-ui.html) is the new white + depot
green (#167A4A) version (Aymen's detailed edit feedback is still open and
non-blocking). This repo starts from the v1 plan in
[`docs/v1-spec.md`](docs/v1-spec.md) (status: READY_FOR_APPROVAL). The eight-bot re-study that picked subject
#30 (Military Logistics) over #31 is in
[`docs/verdict-8-bot-restudy.md`](docs/verdict-8-bot-restudy.md).

**Integrated P0 (Dec 2026):** the landed slices are wired end-to-end —
destination-aware transfers (S-6: Djelfa seed, `grandNet` = sum of cells,
+100 vs the old single-sided seed), CSV import (all-or-nothing with a
localized row-error report) / export / backup-verify UI, real QR voucher
generation + scan-back with confirmation and a duplicate guard, hub
sync from the web (push marks synced only on server accept, pull appends
missing events, bilingual conflict cards whose resolution appends an
audit event locally and pushes a resolution field-edit), and `POST /plan`
(planner core on a prepared matrix) consumed by the Requests page with
honest refusals (`ERR_PLAN_ITEM_WEIGHT` etc.) and a labelled demo fallback
when the hub is unreachable or store data is incomplete. What remains
honest limits: no authentication anywhere; the QR checksum detects typos
only — it is **not** a signature; camera scan needs a secure context
(https/localhost, Chromium BarcodeDetector) with manual entry as fallback;
live planning needs the hub plus a prepared matrix and complete store
data (request lines, item weights/volumes, drop coords/windows, vehicle
m3/range — the current demo fixtures lack several, so the live button
refuses and shows the labelled demo plan); pulled `field_edit` events are
session-local in the browser (no field_edit store table yet — resolution
via adjust-audit + hub field-edit suffices for P0); OPFS storage is later.

**Run it:**

```bash
# Web app (dev, foreground — Ctrl-C before the checks below,
# or use a second terminal)
cd apps/web && npm install && npm run dev        # http://localhost:3000
```

```bash
# Web checks (all must pass), then production serve (from apps/web)
cd apps/web && npm run lint && npm run typecheck && npm run test:i18njsx && npm run test:arabic && node scripts/check-i18n-jsx.mjs && npm run test:replay && npm run test:i18n && npm run test:store && npm run test:csv && npm run test:qr && npm run test:sync && npm run test:planner-derive && npm run build
npm run start                                     # production serve
cd ../..
# Python checks (Python 3.11; installs dev deps incl. pytest + ortools)
python3.11 -m venv .venv && .venv/bin/pip install -r server/requirements.txt -r server/requirements-dev.txt
.venv/bin/python -m pytest server/tests -q && .venv/bin/python -m unittest discover -s server/planner/tests -v
```

```bash
# Everything via Docker, from the repo root (web :3000, hub :8000/health; hub DB on the tamwin-hub-data volume)
docker compose up --build

# Week-1 spikes (unchanged Python harnesses, not integrated into the web app)
python3 spikes/week1-sync/run.py                 # then: git checkout -- spikes/week1-sync/out/results.json
python3 -m unittest discover -s spikes/week1-routing/tests -v   # unit tests only, no 289 MB extract download in CI
./benchmarks/run_benchmarks.sh   # B-1/B-2/B-3 measured benchmarks (see benchmarks/README.md)
```

Hub URL: copy `.env.example` to `.env` and set
`NEXT_PUBLIC_TAMWIN_HUB_URL` before building — it is baked into the web
bundle at build time (default `http://localhost:8000`).

**Honest limits of this scaffold** (no full AC-1/AC-5 product pass
claimed — the Ledger store slice was browser-verified on 2026-12-09 in
headless Chromium: fixture seed, receipt append via the form, reload
persistence from IndexedDB, and an offline reload rendering the ledger;
planner/print airplane-mode flows remain unproven):

- i18n: every user-visible string — including the design notes and the
  corridor label — comes from `apps/web/src/lib/messages.json` with FR + AR
  values (`npm run test:i18n` in CI fails if any key lacks either language).
  This is **not** a full spec AC-3 product pass (Arabic-tolerant
  ledger search and locale-collator item sort exist; full
  Arabic-aware sort/search everywhere remains future work).
- Browser store (slice 1): the Ledger page reads/writes a real SQLite
  database in the browser via sql.js (WASM), persisted as exported bytes
  in IndexedDB after every write and seeded once from `fixtures/*.json`
  (still sample data). Known limit: whole-DB export per write — fine at
  single-depot v1 scale; an OPFS-backed engine is a later slice behind
  the same `LedgerStore` interface. Browser-verified 2026-12-09
  (headless Chromium/CDP): seed → append receipt → reload persists →
  offline reload renders the ledger. Dashboard/Requests/Voucher read the store (planner still needs the hub for live routes). Persisted state: IndexedDB (ledger bytes + device id) and
  `localStorage` (AR/FR preference, sync cursor, QR scanned ids,
  last-plan snapshot).
- Offline shell: the service worker caches the app shell (`/`,
  manifest, `/icon.svg` and the PNG PWA icons — `/icon-192.png`,
  `/icon-512.png`, `/icon-maskable-512.png`, `/apple-touch-icon.png`) on
  install, navigations are network-first with the
  cached `/` as offline fallback, and `/_next/static/*` plus
  `/sql-wasm.wasm` and `/sql-wasm-browser.wasm` are cache-first at runtime (fixture JSON is bundled
  into those JS chunks, so it is covered after the first visit). No API
  response caching in the service worker (the web app calls the optional
  hub when online — sync push/pull and `POST /plan` — and works offline
  without it), no background sync.
- Ledger replay derives on-hand/by-type totals from stored events
  (SQL aggregation + rebuilt `stock_levels`; the pure-TS `replay.ts`
  remains for fixture pages/tests); there is deliberately **no
  edit/delete path for events** — append-only triggers in the schema
  reject UPDATE/DELETE (spec M-2). Conflict resolution is built: it
  appends a zero-qty audit event locally and pushes a resolution
  field-edit to the hub (pulled `field_edit` events stay session-local
  in the browser — see the honest limits in the Integrated P0 note).
- `server/` hub: sync push/pull/conflicts + `POST /plan` implemented, but
  no auth/TLS (localhost CORS only) — a local research prototype, never
  expose it. Planner consumes a prepared matrix only (no OSM graph
  building in the hub; that stays spike-side). The spikes remain
  standalone Python harnesses.
- Dependencies are intentionally minimal: Next.js/React/TypeScript,
  sql.js (browser store) and qrcode (voucher generation) in `apps/web`;
  FastAPI/uvicorn plus the pinned OR-Tools planner (`ortools==9.15.6755`,
  Python 3.11) in `server/`.

## Why this exists

Headquarters ERPs (SAP, GCSS-Army, Maximo, LOGFAS) are bought and deployed, and
auditors keep finding the same thing one layer below them: the field falls back
to spreadsheets because the systems assume connectivity, a central server and a
trained user. Documented examples (GAO, UK NAO, Bundesrechnungshof, DoD IG) are
in [`docs/gaps-and-fixes.md`](docs/gaps-and-fixes.md).

Honest framing: those failures are documented in other defence organisations.
No public ANP logistics audit was found, so Algerian relevance is inferred from
offline reality, Arabic-first use and geography — not claimed as a documented
Algerian fact. Tamwin is a research prototype: no real data, no affiliation with
any ministry or army, no security claims.

## v1 in one page (target; see honest limits above for what the current prototype proves)

- **Offline-first by default.** Next.js PWA against a local store (browser
  SQLite via WASM). Receipt, issue, browse and print work in airplane
  mode; live planning needs the optional hub plus a prepared matrix. The
  FastAPI hub is optional.
- **The ledger is the truth.** Stock is never edited; on-hand is computed by
  replaying immutable events (who, what, when, why, signed quantity).
- **Arabic and French as first languages.** Full RTL, one-tap toggle,
  Arabic-aware search/sort, printable vouchers in either language.
- **Road-aware resupply planner.** OR-Tools VRP over an OpenStreetMap road
  graph ( Algeria extracts via Geofabrik, ODbL): feasible stop sequences, load
  sheets, ETAs under capacity and time windows.
- **Partition-safe sync.** Two devices work offline, merge on reconnect with no
  lost events; same-field conflicts surface as review cards, resolution logged.
- **Zero-config deploy.** `docker compose up` → working app in under 10 minutes.
  CSV import of existing stock sheets; one-click export of everything.

Out of scope for v1: multi-depot regional optimisation, RBAC/security claims,
native mobile apps, GPS/telemetry, incumbent ERP integrations, demand
forecasting, blockchain, 3D digital twin, AI chatbot.

## Repo layout

| Path | What goes there |
|---|---|
| `apps/web/` | Next.js PWA (offline store, RTL UI, QR vouchers) |
| `server/` | Optional FastAPI hub (sync push/pull/conflicts + `POST /plan`) |
| `server/planner/` | OR-Tools VRP planner core on a prepared matrix (+ independent verifier, tests) |
| `fixtures/` | Labelled sample data only — never real stock data |
| `benchmarks/` | Planning-time, sync-convergence and ledger-replay harnesses + results |
| `spikes/week1-sync/` | Week-1 pass/fail spike: two offline profiles converge byte-identical |
| `spikes/week1-routing/` | Week-1 pass/fail spike: Blida→Laghouat route on OSM extract < 60 s |
| `docs/` | v1 spec, 8-bot verdict, gap analysis |
| `design/` | `tamwin-ui.html` (baseline mockup, pending Aymen's edits) + `tamwin-ui-p0.html` (P0 integration mockup) |
| `LICENSE` / `docker-compose.yml` / `.github/` | MIT licence / one-command stack / CI |

## Build order (from the approved spec)

1. **Week 1 spikes first.** Sync convergence and OSM routing are pass/fail. If
   either fails, cut scope (single-device mode or distance-matrix planner) —
   never fake the result.
2. **3-week trimmed v1:** ledger + offline store + Arabic/French shell +
   CSV import/export + simple planner.
3. **6-week full v1:** conflict cards, QR vouchers, full VRP, benchmark
   harness, demo video, README polish.

Benchmarks published in `benchmarks/` (B-1 modelled baseline — no human
timing measured yet; B-2 sync 1,000 ops; B-3 replay), honestly labelled —
see `benchmarks/README.md`.

## Posting rule

No LinkedIn post until the repo is public (benchmarks are published in
`benchmarks/`). The post
claims only what the demo proves: offline-first execution layer, Arabic/French
first, replayable stock truth. No ministry/army partnership or adoption claims,
ever.

## Licence

MIT License — see [`LICENSE`](LICENSE) (Copyright 2026 Aymen Belkadi).
Tamwin remains a research prototype with labelled sample data only; the
licence changes none of the honest limits above.
