# Tamwin (تموين): v1 Feature Specification

> **Dated plan/decision document — for current state see the root README honest limits.**

**Status: READY_FOR_APPROVAL · Version: v1**

## 1. Promise

A depot clerk, in Arabic or French, on a laptop with no internet, records real stock truth and pulls a road-feasible resupply plan in minutes. Today's suites serve a connected headquarters; the execution layer below still runs on spreadsheets.

## 2. MUST for v1

**M-1 Offline-first by default.** A Next.js PWA. Every core action (receipt, issue, browse, plan, print) runs against a local store, browser SQLite via WASM; the FastAPI hub is optional. Incumbents hard-fail without VPN and a central server.
*AC-1:* with airplane mode on, from cold start, the clerk completes receipt, issue, planning and printing flows; a reload mid-flow loses nothing.

**M-2 The ledger is the truth.** Nobody edits stock; on-hand is computed by replaying immutable events (who, what, when, why, signed quantity). Incumbents hide stock behind screens and exports; a spreadsheet accepts any edit.
*AC-2:* no API or UI path mutates stock directly; replaying an exported ledger reproduces every stock figure exactly (CI property test).

**M-3 Arabic and French as first languages.** Full RTL, one-tap language toggle, Arabic-aware search and sort, vouchers printable in either language. Incumbents ship English first and bolt translation on.
*AC-3:* i18n lint finds zero hardcoded strings; the RTL layout test passes; the same voucher renders identically in Arabic and French.

**M-4 Road-aware resupply planner.** OR-Tools capacitated VRP over an OSM road graph: open requests, fleet and depot in; per-vehicle stop sequences, load sheets and ETAs out, under capacity and time windows. Incumbents plan manually on straight-line distances.
*AC-4:* on the published 8-drop scenario: feasible plan (every drop served, capacities respected) in under 60 seconds on a laptop; a fixed seed reproduces it.

**M-5 Partition-safe sync.** Two clerks work offline on separate devices; on reconnect, events merge with no manual database work, a same-field conflict surfaces as a review card, and the resolution is logged. Incumbent sync failure ends with a call to the integrator.
*AC-5:* a CI harness runs seeded dual-partition workloads, 500+ mixed operations: zero lost events, byte-identical convergence on both devices, every conflict flagged for one-click review.

**M-6 Zero-config deploy with an escape hatch.** `docker compose up`, nothing else: SQLite inside, no external services. CSV import accepts existing stock sheets; one click exports everything (CSV plus SQLite backup). Incumbents demand months of integrator rollout and lock data in.
*AC-6:* from `docker compose up` to a working app in under 10 minutes with no external services; an export-then-import round-trip leaves the ledger unchanged.

## 3. Differentiators

**D-1 Conflict cards.** A same-field conflict renders bilingually, side by side: "Blida issued 20 units" vs "Djelfa received 20 units"; one click resolves it and the decision lands in the ledger.

**D-2 Provable stock.** Event sourcing in an open codebase: any auditor replays the ledger to the exact figure; no vendor assurance in the loop.

**D-3 Plans on public roads.** Routing runs on OpenStreetMap: any region with OSM coverage plans correctly, zero GIS procurement.

**D-4 The paper bridge.** Vouchers and manifests print with QR codes and scan back in-browser, offline. The paper process everyone actually uses becomes data capture.

## 4. Out of scope for v1

- Multi-depot regional optimization: needs a real command structure; one depot proves the model.
- RBAC or security-hardening claims: no real organization to model; a demo ACL pretending military security is dishonest.
- Native mobile apps: the PWA covers laptop-first clerks; stores cost two of three weeks.
- GPS and telemetry: hardware and a real fleet are unavailable by constraint.
- Incumbent integrations (SAP, GCSS, LOGFAS class): no access exists; clean CSV/API export positions Tamwin as the execution layer underneath.
- Demand forecasting: no real consumption history; the ledger records what would make an honest forecast possible later.
- Blockchain ledger, 3D digital twin, AI chatbot: documented traps; each fails exactly where offline-first must succeed.

## 5. Data model (11 entities)

Every entity: `id` (ULID), `origin_device_id`, `updated_at`. Sync = anti-entropy exchange of append-only events; derived tables never sync.

1. **Depot**: name_ar, name_fr, wilaya_code, lat, lng
2. **Item**: sku, name_ar, name_fr, unit, category, shelf_life_days, min_stock
3. **StockEvent** (append-only): depot_id, item_id, type (receipt, issue, adjust, transfer, expire), qty_signed, ref_doc, actor, occurred_at, recorded_at, note
4. **StockLevel** (derived): depot_id, item_id, on_hand, committed, as_of_event_id
5. **Request**: unit_label, depot_id, drop_point_id, priority, needed_by, status, created_by
6. **RequestLine**: request_id, item_id, qty
7. **Vehicle**: plate, capacity_kg, capacity_m3, range_km, home_depot_id
8. **DropPoint**: label_ar, label_fr, lat, lng, window_start, window_end
9. **Plan**: created_by, created_at, seed, objective, status
10. **PlanStop**: plan_id, vehicle_id, seq, drop_id, eta, load
11. **Device**: name, last_sync_at

## 6. The 90-second demo (public data only)

- **0:00** Cold laptop, browser offline, badge visible. Arabic RTL dashboard, demo depot in Blida, items labelled "sample fixture", OSM map.
- **0:15** Three requests arrive from Médéa, Djelfa, Laghouat along the N1; the clerk records an offline issue and prints the QR voucher.
- **0:35** One click on "Plan resupply": the convoy draws along the real N1 from OSM; Arabic load sheets per vehicle; kilometres and hours off the road graph.
- **0:60** A second browser profile, offline, edits the same request. Reconnect: sync runs, one conflict card, one click resolves it, audit timeline shows both events, stock converges.
- **0:80** One click exports CSV plus SQLite backup. Close on the repo URL, tagline in Arabic and French.

## 7. Three benchmarks, measured honestly

**B-1 Planning time.** The published 8-drop scenario, planned by hand in a spreadsheet, then in Tamwin, same operator; report wall-clock to a feasible plan. Honest labels: n=1, self-measured, rubric in the repo for re-running.

**B-2 Sync convergence.** A CI harness seeds 2-5 partitions, 1,000 mixed operations; report lost events (target: 0), convergence time, conflicts needing a human. Honest labels: synthetic, seeded, reproducible, lab-grade.

**B-3 Stock integrity.** Replay a ground-truth ledger with injected duplicates and out-of-order arrivals; derived stock must equal ground truth at every checkpoint, every historical figure reproducible from events alone. Honest label: self-consistency, not a field audit, wherever it appears.

---

Approval: reply "v1 approved" to make this the build contract.
