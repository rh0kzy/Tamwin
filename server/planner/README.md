# Tamwin planner core (`server/planner/`)

OR-Tools capacitated VRP core for Tamwin resupply planning: a prepared
road **matrix + scenario in, independently verified routes out**. This is
the P0-3 solver core only — no endpoint wiring, no persistence, no web
(see "Explicitly NOT-YET" below).

Adapted from the week-1 routing spike (`spikes/week1-routing/src/plan.py`
stages 5–6 + `src/verify.py`). On the committed spike matrix + scenario
this core reproduces the spike plan exactly (same routes, ETAs, total
1,048,376 m) and the spike verifier's 9 tests pass unchanged against the
adapted verifier (plus 2 new cases: reported-load mismatches,
`vehicle_id` keying).

## Boundary (what stays spike-side)

The 289 MiB Geofabrik extract, corridor clip, graph build, node snapping
and Dijkstra matrix construction remain in the spike
(`spikes/week1-routing/`). This core never touches OSM data: it consumes
the spike's `results/matrix.json` shape (`distance_m`, `time_s`, optional
`snap_m`) and runs in milliseconds-to-seconds of solver time without any
extract present. Preparing/caching the graph on the hub is the later
endpoint-integration step (ADR §5.5 cache layout below).

## API

```python
from planner import plan_routes, verify_plan

result = plan_routes(matrix, scenario, time_limit_s=10)
```

- `matrix`: `{"distance_m": [[...]], "time_s": [[...]], "snap_m": [...]?}`
  — node 0 = depot, 1..n = drops in scenario order (spike shape).
- `scenario`: spike `scenario.json` shape — `depot` windows,
  `drops[]` each with explicit `demand_kg` / `demand_m3` + windows,
  `vehicles[]` with `capacity_kg` / `capacity_m3` / `range_km`
  (+ optional `vehicle_id` / `drop_point_id` passthrough), 
  `service_time_min` (default 20), `seed`.
- Returns a JSON-serialisable dict: `status` (`FEASIBLE`/`INFEASIBLE`),
  `reason`, `solver_status`, `requested`/`served`/`unserved`,
  `total_distance_m`, `vehicles[]` (per-vehicle stops with `arrival_s`,
  cumulative `load_kg_after`/`load_m3_after`, totals `load_kg`/`load_m3`,
  `departure_s`/`return_s`/`route_distance_m`), `violations`, `seed`,
  `snap_m`. Malformed input raises `ValueError`.
- `FEASIBLE` means: every drop served exactly once **and**
  `verify_plan(...) == []` (loads, range, windows, arrivals recomputed
  independently). A solver plan that fails verification is reported
  `INFEASIBLE` with violations attached — never a partial plan dressed
  as success. `INFEASIBLE` always lists every drop as unserved.
  Zero drops is `FEASIBLE` with 0 served (not a failure).

### Demands and the Item extension point

Demands are carried **explicitly** per drop (`demand_kg`, `demand_m3`)
in the scenario input. The web `Item` entity has no weight/volume fields
yet; contracts §5.5 defines the derivation (`qty × item.unit_weight_kg`)
and refusal (`ERR_PLAN_ITEM_WEIGHT`) for the endpoint/client layer, and
§1.1 adds `Item.unit_weight_kg` / `unit_volume_m3` as the extension
point. This core neither reads the ledger nor invents weights.

Fractional demands/capacities are supported without truncation:
integral inputs (the spike scenario) go through the spike's exact
integer path; fractional kg/m³ are scaled ×1000 for OR-Tools per
dimension (feasibility-preserving).

### Determinism — empirical, not a solver guarantee

Search strategies are fixed exactly as in the spike
(`PATH_CHEAPEST_ARC` + `GUIDED_LOCAL_SEARCH`, input order preserved).
OR-Tools 9.15 exposes **no `random_seed`** for these strategies, so the
scenario `seed` is recorded in the result for provenance but does not
drive any RNG — this module does not fake seed control. Two consecutive
solves on the same machine/build returned byte-identical routes in the
spike harness and in this module's `test_two_run_determinism`; a
different OR-Tools version or machine may return a different (still
verified-feasible) plan. Feasible, not proven optimal (the spike found
no optimality certificate either).

## Run the tests

Python 3.11 + OR-Tools 9.15 (`requirements.txt` here; OR-Tools 9.15 has
no wheel for Python 3.15+):

```bash
python3.11 -m venv .venv && .venv/bin/pip install -r server/planner/requirements.txt
.venv/bin/python -m unittest discover -s server/planner/tests -v
# Ran 21 tests — OK  (committed spike matrix+scenario: 8/8, windows,
# capacities, two-run determinism; synthetic infeasible-capacity and
# empty-request cases; verifier failure modes)
```

No OSM extract, network, or `data/` directory is needed.

## ADR summary (contracts §5, adopted direction)

**Adopted: Option A — FastAPI endpoint with prepared-graph cache on the
hub, with Option C (offline batch CLI) as the documented degradation
path.** Option B (in-browser JS solver) is rejected for v1: no proven
path, unknown 8-drop feasibility/determinism, heavy graph-in-browser
costs. Rationale, measured facts (289 MiB extract; 32.7 s cold planning
on the spike laptop; empirical seed determinism; Python 3.11/osmium
constraints), criteria table and the M-1 honesty note (planning then
needs the local hub reachable — still no internet — while
receipt/issue/browse/print stay browser-only) live in `p0-contracts.md`
§5.1–§5.8, which this module follows. This README does not re-litigate
that decision.

### Later endpoint shape (not implemented here)

`POST /plan` on the hub (contracts §5.5): request `{seed,
service_time_min, solver_time_limit_s, depot, vehicles[], stops[]}` —
stops carry `drop_point_id, lat, lng, windows, demand_kg, demand_m3`
windows in minutes-after-midnight (the spike shape this core accepts,
plus lat/lng for the graph layer). Responses: `200 feasible`
(`status`, `seed`, `extract_sha256`, `graph_cache`, `stages_s`,
`routes[]` with per-stop `eta_at`/`load_*_after`, `violations: []`);
`422 ERR_PLAN_INFEASIBLE {unserved[]}`; `422 ERR_PLAN_INPUT {field}`;
`503 ERR_PLANNER_GRAPH_NOT_READY`; `409 ERR_PLAN_BUSY` (single-flight).
A `200` must pass server-side re-verification (`violations: []`) before
responding — this core's `verify_plan` is that self-check.

Cache layout (hub data volume, git-ignored): `extract/` (PBF + recorded
SHA-256), `clip/`, `graph/` (keyed by extract SHA + bbox + speed-model
version), `matrices/` (keyed by node-coord hash + extract SHA + model
version). Lazy preparation on first `/plan`; progress via repeated
`503` polling (no websockets in P0).

### Persistence it implies (Plan / PlanStop, contracts §5.6)

On feasible: `plans{id, origin_device_id, updated_at, created_by,
created_at, seed, objective='travel_time', status='feasible',
extract_sha256}` + one `plan_stops{plan_id, vehicle_id, seq, drop_id,
eta_at, load_kg, load_m3}` per stop (`load_*` = cumulative served after
that stop — this core emits exactly those as `load_kg_after` /
`load_m3_after`) + a `field_edit` per included Request
(`status: open→planned`). On infeasible: nothing persisted. Plans are
local artefacts in v1 (excluded from the sync envelope; they ride in
backup JSON/SQLite). None of this exists yet — see below.

## Explicitly NOT-YET

- **No endpoint wiring:** `server/main.py` has no `/plan`; this package
  is importable by the hub later, untouched by this change.
- **No graph preparation:** no extract/clip/graph/cache code here;
  spike-side only until the endpoint slice.
- **No persistence:** no Plan/PlanStop writes, no request status edits.
- **No web changes:** no demand derivation from ledger lines, no
  `ERR_PLAN_ITEM_WEIGHT` client refusal, no planner UI.
- **No dependency merge:** `ortools==9.15.6755` is pinned in
  `server/planner/requirements.txt` only; folding it into
  `server/requirements.txt` and pinning the hub image to Python 3.11 is
  an integration step for whoever wires the endpoint.
- Feasible ≠ optimal; <60 s remains machine/cache-state specific
  (contracts §5.7). Research prototype; OSM data © OpenStreetMap
  contributors, ODbL (via the spike extract).
