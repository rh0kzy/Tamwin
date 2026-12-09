# Tamwin week-1 routing spike — RESULT: PASS (with stated limits)

Road-aware resupply planner spike for Tamwin v1 (spec `docs/v1-spec.md`
M-4 / AC-4, D-3): OR-Tools capacitated VRP over a **local** OpenStreetMap
road graph, depot Blida, 8 drops on the N1 corridor, measured end-to-end
on this machine.

**Verdict against AC-4** ("feasible plan — every drop served, capacities
respected — in under 60 seconds on a laptop; a fixed seed reproduces it"):

- Feasible plan found, all 8 drops served, kg/m³ capacities, vehicle
  ranges and drop time windows respected (independently re-verified).
- **Planning time 32.7 s** (graph build + snap + matrix + solver) on an
  AMD Ryzen 7 3750H laptop, 8 threads, 13 GiB RAM. Adding the one-time
  clip from the cached Geofabrik PBF: 51.2 s — still under 60 s.
  The first-ever 289 MiB download (196 s on this connection) is one-time
  data preparation, timed separately below; it is not counted in the
  60 s planning gate.
- Fixed seed 42: two consecutive solves returned byte-identical routes
  and departure times (`reproducible_second_solve: true` in
  `results/plan.json`).

Honest limits are listed at the bottom — read them before citing this.

## Run it (one command)

```bash
bash spikes/week1-routing/run.sh            # from the repo root
# or, from this folder:
./run.sh                                     # add --prep to rebuild the clip
```

First run downloads the Geofabrik extract (~289 MiB) into `data/`,
clips it, builds the graph, solves, verifies and writes
`results/plan.json` + `results/matrix.json`. Later runs reuse the cache.
Exit code 0 = PASS, 1 = FAIL (infeasible, violation, >60 s, or rerun mismatch).

Tests for the verifier (no OSM needed):

```bash
cd spikes/week1-routing && .venv/bin/python -m unittest discover -s tests -v
# Ran 9 tests — OK
```

### Prerequisites

- **Python 3.11** (`run.sh` prefers `python3.11`; here the default
  `python3` is 3.15, for which OR-Tools 9.15 has no wheel). `run.sh`
  creates `.venv/` and installs `requirements.txt` (`ortools==9.15.6755`,
  `osmium==4.3.2` for the fallback path).
- **osmium-tool binary** for the fast clip (looked up in `$TAMWIN_OSMIUM`,
  then `PATH`, then `data/tools/osmium`). Install: Debian/Ubuntu
  `sudo apt install osmium-tool`; Arch: build from
  <https://github.com/osmcode/osmium-tool> against `libosmium`+`protozero`
  (that is how it was obtained here: osmium 1.19.1). Without it the
  harness falls back to a single-threaded pyosmium pass over the full
  PBF — correct but several minutes slower, and the <60 s gate would fail.

## Data source (exact)

| Item | Value |
|---|---|
| Source | Geofabrik, <https://download.geofabrik.de/africa/algeria/algeria-latest.osm.pbf> (redirected to `algeria-261208.osm.pbf` on 2026-12-09), OpenStreetMap contributors, **ODbL** |
| File size | 302,579,356 bytes (289 MiB), cached as `data/algeria-latest.osm.pbf` (git-ignored, never committed) |
| SHA-256 | `0291ce9d57d3706491bcbde2b26d553d709f8e296791bb256d584eec401b8bb3` |
| Download (this machine, first setup) | 196 s at ~1.5 MB/s |
| Corridor clip (bbox west 2.3, south 33.2, east 3.85, north 36.7) | `corridor.osm.pbf` 46,971,887 bytes → `highways.osm.pbf` 8,583,953 bytes → `highways.geojsonseq` 37,570,537 bytes |

No live routing API is used anywhere. Every distance/time below comes
from this extract: segment lengths are haversine over the extract
coordinates, travel times are length ÷ speed (way `maxspeed` tag when
usable, otherwise the class defaults table below).

## Scenario (`scenario.json`, seed 42)

Depot Blida + 8 drops. Coordinates are the lat/lng of the named OSM
`place` nodes **in this extract** (ids given). Demands/windows are a
published sample fixture — fictional planning figures, not real stocks.

| Node | lat, lng | OSM node | kg | m³ | Window (local) |
|---|---|---|---|---|---|
| Blida (depot) | 36.4705658, 2.8274937 | 288418022 | — | — | 06:00–20:00 |
| Médéa | 36.265344, 2.766957 | 288417925 | 1800 | 6 | 07:00–13:00 |
| Berrouaghia | 36.1352805, 2.9172738 | 288419592 | 1400 | 5 | 07:30–14:00 |
| Ksar El Boukhari | 35.8863227, 2.750158 | 288420150 | 2200 | 7 | 08:00–15:00 |
| Aïn Oussara | 35.4487268, 2.9073269 | 3870606925 | 2600 | 9 | 09:00–16:00 |
| Hassi Bahbah | 35.0747536, 3.0270488 | 552409728 | 1500 | 5 | 09:30–17:00 |
| Djelfa | 34.671359, 3.254037 | 299681006 | 3200 | 11 | 10:00–18:00 |
| Sidi Makhlouf | 34.1308393, 3.019392 | 552386382 | 1200 | 4 | 10:30–19:00 |
| Laghouat | 33.8063451, 2.8802635 | 264573224 | 2400 | 8 | 11:00–20:00 |

Total demand 16,300 kg / 55 m³ — more than any single vehicle.
Vehicles: T-01 9000 kg / 32 m³ / 850 km, T-02 9000 kg / 32 m³ / 850 km,
T-03 6000 kg / 20 m³ / 450 km. Service time 20 min per drop (assumption).
Roads retained: `motorway…tertiary` (+links) and `unclassified`,
oneway-aware; residential/service/last-mile streets are excluded
(drops snap to the nearest retained node, snap distances recorded).
Graph: 18,734 ways, 527,536 segments, 520,884 nodes.

Speed defaults when no usable `maxspeed` tag (planning assumptions,
not measurements): motorway 100, trunk 80, primary 80, secondary 70,
tertiary 60, unclassified 50 km/h.

## Measured results (real run, 2026-12-09, this machine)

Final run: `bash spikes/week1-routing/run.sh --prep` (Ryzen 7 3750H,
8 threads; Dijkstra matrix parallelised over 4 workers — the sequential
fallback measured 21–27 s for the same stage in most runs).

| Stage | Seconds |
|---|---|
| Prep: sha256 + osmium extract/tags-filter/export (PBF cached) | 18.5 |
| Graph build from highway ways | 8.3 |
| Snap + Dijkstra matrices (9×9) | 14.2 |
| OR-Tools solve (budget 10 s) | 10.2 |
| **Planning time (graph+snap/matrix+solve)** | **32.7** |
| Second solve (reproducibility check, not counted above) | 10.0 |
| Wall clock of the whole `--prep` run | 61.9 |

Plan (departures 06:00; all times recomputed by the verifier):

| Vehicle | Route | Distance | Return | Load |
|---|---|---|---|---|
| T-01 (9000 kg/32 m³, range 850 km) | Hassi Bahbah 09:30 → Laghouat 11:50 → Sidi Makhlouf 12:37 → Djelfa 13:43 | 732.4 km | 16:58 | 8300 kg / 28 m³ |
| T-02 (9000 kg/32 m³, range 850 km) | Médéa 07:00 → Berrouaghia 07:38 → Aïn Oussara 09:00 → Ksar El Boukhari 09:59 | 316.0 km | 11:21 | 8000 kg / 27 m³ |
| T-03 (6000 kg/20 m³, range 450 km) | unused | 0 km | — | 0 |

Total distance 1,048,376 m. Checks (automated, `results/plan.json`
`violations: []`): 8/8 drops served exactly once; kg and m³ within
capacity on both used vehicles; routes within range; every service
start inside its window (tightest slack: Djelfa, 257 min before window
end; Médéa's window start binds — raw arrival 06:26, service 07:00);
snap distances 3–352 m (worst: Sidi Makhlouf 352 m).

Road-graph distances from Blida (fastest-path matrix): Médéa 35.6 km /
26 min, Berrouaghia 55.4 / 40, Ksar El Boukhari 95.5 / 62, Aïn Oussara
157.5 / 100, Hassi Bahbah 204.8 / 135, Djelfa 258.4 / 175,
Sidi Makhlouf 325.0 / 227, Laghouat 366.9 / 254.

## Honest limits vs. the full AC-4 criterion

- **<60 s is machine- and budget-specific.** 32.7 s here includes a
  10 s solver budget (GUIDED_LOCAL_SEARCH runs to its budget; budgets
  of 5 s and 20 s produced the identical plan on this machine, so the
  plan is not a proven optimum — no optimality certificate). The first
  successful sequential-matrix runs measured planning at ~40 s. A
  slower laptop, a cold pip install, or counting the 196 s first
  download would exceed 60 s — download/clip are one-time data prep.
- **Routing graph is intercity-only.** `residential`/`service`/urban
  streets are excluded; ETAs end at the nearest retained road node
  (≤352 m from each place node here). Full street-graph routing is
  v1 work, not proven by this spike.
- **Travel times are a speed model, not traffic.** Per-way `maxspeed`
  tags where present, class defaults otherwise; no congestion,
  checkpoints, weather or roadworks. Dijkstra is by time, so matrix
  distances are "distance along the fastest path" (e.g. Blida→Laghouat
  366.9 km fastest vs 355.3 km shortest measured in prototyping).
- **Time windows are wide.** Minimum slack to a window end is 257 min;
  the scenario proves the constraint machinery (capacities, range,
  windows, waiting) end-to-end, not tight-window stress. Demands are
  fictional fixture figures; coordinates are real OSM place nodes.
- **Seed handling:** OR-Tools 9.15 search parameters for these
  strategies expose no `random_seed`; determinism rests on fixed
  strategies + input order and is verified empirically by the double
  solve. A different OR-Tools version/machine may return a different
  (still feasible) plan.
- **Bbox clip:** shortest paths are searched inside
  2.3–3.85°E / 33.2–36.7°N only; exotic detours outside the corridor
  box are invisible to this spike.
- No human spreadsheet baseline was measured (the modelled clerk
  baseline is benchmark B-1 in `benchmarks/`; separate from this AC-4
  gate). n=1 machine, self-measured.
- Research prototype: sample fixture data only, no affiliation with
  any ministry or army, no security claims. OSM data © OpenStreetMap
  contributors, ODbL.

## Files

| Path | What |
|---|---|
| `run.sh` | One-command runner (venv + harness) |
| `src/plan.py` | Extract prep, graph build, snap, Dijkstra, OR-Tools VRP, timed stages, `results/*.json` writer |
| `src/verify.py` | Independent plan checker (loads, ranges, windows, coverage) |
| `scenario.json` | Published 8-drop scenario (seed 42) |
| `tests/test_verify.py` | 9 unit tests (feasible pass + each failure mode) |
| `results/plan.json` | Machine-readable plan + timings + verdict from the run above |
| `results/matrix.json` | 9×9 road-graph distance/time matrices + snap distances |
| `data/` (git-ignored) | Geofabrik PBF + clips — re-downloaded by `run.sh` when missing |

