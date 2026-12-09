# Tamwin (تموين)

Open-source, offline-first execution layer for depot stock and resupply work.
Arabic and French first, runs on one ordinary laptop with no internet, and every
stock figure can be replayed from an append-only event ledger.

**Status: folder created 9 Dec 2026; UI mockup added 9 Dec 2026. App code not
built yet.** This repo starts from the approved v1 plan in
[`docs/v1-spec.md`](docs/v1-spec.md). The eight-bot re-study that picked subject
#30 (Military Logistics) over #31 is in
[`docs/verdict-8-bot-restudy.md`](docs/verdict-8-bot-restudy.md). The clickable
single-file design baseline is [`design/tamwin-ui.html`](design/tamwin-ui.html)
(open it in a browser; Aymen's edit feedback is still to come).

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

## v1 in one page

- **Offline-first by default.** Next.js PWA against a local store (browser
  SQLite via WASM). Receipt, issue, browse, plan and print all work in airplane
  mode. The FastAPI hub is optional.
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
| `server/` | Optional FastAPI hub (ingest/sync endpoint) |
| `fixtures/` | Labelled sample data only — never real stock data |
| `benchmarks/` | Planning-time, sync-convergence and ledger-replay harnesses + results |
| `spikes/week1-sync/` | Week-1 pass/fail spike: two offline profiles converge byte-identical |
| `spikes/week1-routing/` | Week-1 pass/fail spike: Blida→Laghouat route on OSM extract < 60 s |
| `docs/` | v1 spec, 8-bot verdict, gap analysis |
| `design/` | `tamwin-ui.html` — single-file clickable UI mockup (baseline, pending Aymen's edits) |

## Build order (from the approved spec)

1. **Week 1 spikes first.** Sync convergence and OSM routing are pass/fail. If
   either fails, cut scope (single-device mode or distance-matrix planner) —
   never fake the result.
2. **3-week trimmed v1:** ledger + offline store + Arabic/French shell +
   CSV import/export + simple planner.
3. **6-week full v1:** conflict cards, QR vouchers, full VRP, benchmark
   harness, demo video, README polish.

Benchmarks to publish, honestly labelled: planning time vs spreadsheet on the
published 8-drop scenario (n=1, self-measured); sync harness over 1,000 seeded
operations (lost events target 0); ledger replay vs ground truth with injected
duplicates (self-consistency, not a field audit).

## Posting rule

No LinkedIn post until the repo is public and the benchmarks exist. The post
claims only what the demo proves: offline-first execution layer, Arabic/French
first, replayable stock truth. No ministry/army partnership or adoption claims,
ever.

## Licence

To be chosen before the repo goes public (decision pending — see
`docs/v1-spec.md`). Until then: all rights reserved, research prototype.
