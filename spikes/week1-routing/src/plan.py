#!/usr/bin/env python3
"""Tamwin week-1 routing spike: OSM extract -> road graph -> OR-Tools VRP.

Pipeline (see README.md in this folder for the full story):
  1. Geofabrik Algeria PBF (cached in data/, downloaded once if missing)
  2. osmium-tool extract/tags-filter/export -> highway ways (GeoJSONSeq);
     pyosmium fallback if the osmium binary is unavailable (much slower)
  3. Directed road graph in Python (oneway-aware), segment lengths are
     haversine over the extract coordinates; travel times use the way's
     maxspeed tag or a documented per-class default speed
  4. Snap depot + drops to the nearest retained-road node, run Dijkstra
     (by time) from each snapped node -> distance/time matrices
  5. OR-Tools capacitated VRP with kg + m3 capacities, per-vehicle range,
     drop time windows and service times; solved twice (fixed seed /
     deterministic strategies) and compared for reproducibility
  6. Independent verification (src/verify.py) + timed stages

AC-4 "planning time" here = graph build + snap + matrix + first solve.
The one-time download/clip stages are timed and reported separately.
"""
from __future__ import annotations

import argparse
import hashlib
import heapq
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

HERE = Path(__file__).resolve().parent
SPIKE_DIR = HERE.parent
DATA_DIR = SPIKE_DIR / "data"
RESULTS_DIR = SPIKE_DIR / "results"
GEOFABRIK_URL = "https://download.geofabrik.de/africa/algeria/algeria-latest.osm.pbf"
EARTH_R_M = 6371008.8

# Highway classes retained in the routing graph. Last-mile street classes
# (residential, service, living_street, footway, ...) are excluded: this is
# an intercity corridor planner, and drops snap to the nearest retained
# road node (snap distance is recorded per point).
KEEP_HIGHWAY = {
    "motorway", "motorway_link", "trunk", "trunk_link",
    "primary", "primary_link", "secondary", "secondary_link",
    "tertiary", "tertiary_link", "unclassified",
}
# Fallback speeds km/h when a way has no usable maxspeed tag (documented
# planning assumptions for this spike, not measured road performance).
DEFAULT_SPEED_KMH = {
    "motorway": 100, "trunk": 80, "primary": 80,
    "secondary": 70, "tertiary": 60, "unclassified": 50,
}
SOLVER_TIME_LIMIT_S = 10


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_R_M * math.asin(min(1.0, math.sqrt(a)))


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


# --------------------------------------------------------------------------
# Stage 1/2: local extract preparation (one-time, cached in data/)
# --------------------------------------------------------------------------

def find_osmium() -> Path | None:
    env = os.environ.get("TAMWIN_OSMIUM")
    if env and Path(env).exists():
        return Path(env)
    found = shutil.which("osmium")
    if found:
        return Path(found)
    local = DATA_DIR / "tools" / "osmium"
    return local if local.exists() else None


def ensure_geofabrik_extract() -> tuple[Path, dict[str, object]]:
    pbf = DATA_DIR / "algeria-latest.osm.pbf"
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    downloaded = False
    if not pbf.exists():
        tmp = pbf.with_suffix(".osm.pbf.part")
        print(f"[prep] downloading {GEOFABRIK_URL} ...", flush=True)
        if shutil.which("curl"):
            subprocess.run(
                ["curl", "-L", "--fail", "-o", str(tmp), GEOFABRIK_URL],
                check=True,
            )
        else:
            urllib.request.urlretrieve(GEOFABRIK_URL, tmp)
        tmp.rename(pbf)
        downloaded = True
    info: dict[str, object] = {
        "file": pbf.name,
        "bytes": pbf.stat().st_size,
        "sha256": sha256_file(pbf),
        "downloaded_this_run": downloaded,
        "source_url": GEOFABRIK_URL,
    }
    return pbf, info


def ensure_highways_geojsonseq(pbf: Path, bbox: dict, force: bool) -> Path | None:
    """Clip + filter + export with osmium-tool. Returns None if unavailable
    (caller then uses the slow pyosmium fallback over the full PBF)."""
    out = DATA_DIR / "highways.geojsonseq"
    if out.exists() and not force:
        return out
    osmium = find_osmium()
    if osmium is None:
        print("[prep] osmium-tool binary not found; pyosmium fallback will be slow")
        return None
    corridor = DATA_DIR / "corridor.osm.pbf"
    highways = DATA_DIR / "highways.osm.pbf"
    bbox_str = f"{bbox['west']},{bbox['south']},{bbox['east']},{bbox['north']}"
    print(f"[prep] osmium extract -b {bbox_str} ...", flush=True)
    subprocess.run(
        [str(osmium), "extract", "-b", bbox_str, str(pbf),
         "-o", str(corridor), "--overwrite", "--strategy=complete_ways"],
        check=True,
    )
    print("[prep] osmium tags-filter w/highway ...", flush=True)
    subprocess.run(
        [str(osmium), "tags-filter", str(corridor), "w/highway",
         "-o", str(highways), "--overwrite"],
        check=True,
    )
    print("[prep] osmium export geojsonseq linestring ...", flush=True)
    subprocess.run(
        [str(osmium), "export", str(highways), "-f", "geojsonseq",
         "--geometry-type=linestring", "-o", str(out), "--overwrite"],
        check=True,
    )
    return out


def iter_ways_geojsonseq(path: Path):
    with path.open(encoding="utf-8") as f:
        for line in f:
            line = line.strip().lstrip("\x1e")
            if not line:
                continue
            feat = json.loads(line)
            yield feat["geometry"]["coordinates"], feat["properties"]


def load_ways_pyosmium_fallback(pbf: Path, bbox: dict):
    """Slow one-pass fallback: way handler over the full Geofabrik PBF.
    Only highway ways with at least one node inside the bbox are kept."""
    import osmium  # type: ignore

    kept: list[tuple[list[tuple[float, float]], dict]] = []

    class Handler(osmium.SimpleHandler):
        def way(self, w) -> None:  # noqa: N802 - pyosmium API name
            hw = w.tags.get("highway")
            if hw not in KEEP_HIGHWAY:
                return
            coords = []
            inside = False
            for n in w.nodes:
                if not n.location.valid:
                    return
                lat, lon = n.location.lat, n.location.lon
                coords.append((lon, lat))
                if (bbox["south"] <= lat <= bbox["north"]
                        and bbox["west"] <= lon <= bbox["east"]):
                    inside = True
            if inside and len(coords) >= 2:
                props = {k: w.tags[k] for k in
                         ("highway", "oneway", "maxspeed", "junction") if k in w.tags}
                kept.append((coords, props))

    Handler().apply_file(str(pbf), locations=True)
    return iter(kept)


# --------------------------------------------------------------------------
# Stage 3: road graph
# --------------------------------------------------------------------------

@dataclass
class Graph:
    nodes: dict[tuple[int, int], tuple[float, float]] = field(default_factory=dict)
    adj: dict[tuple[int, int], list[tuple[tuple[int, int], int, int]]] = field(
        default_factory=dict
    )
    ways_used: int = 0
    segments: int = 0


def _speed_ms(props: dict, highway: str) -> float:
    raw = props.get("maxspeed", "")
    speed_kmh: int | None = None
    m = re.match(r"(\d+)", raw)
    if m:
        v = int(m.group(1))
        if 0 < v <= 130:
            speed_kmh = v
    if speed_kmh is None:
        speed_kmh = DEFAULT_SPEED_KMH[highway.replace("_link", "")]
    return speed_kmh * 1000.0 / 3600.0


def build_graph(ways) -> Graph:
    g = Graph()
    nodes, adj = g.nodes, g.adj
    for coords, props in ways:
        hw = props.get("highway")
        if hw not in KEEP_HIGHWAY or len(coords) < 2:
            continue
        vel = _speed_ms(props, hw)
        ow = props.get("oneway", "")
        forward_only = ow in ("yes", "1", "true") or "_link" in hw \
            or props.get("junction") == "roundabout"
        reverse_only = ow == "-1"
        pts: list[tuple[int, int]] = []
        for lon, lat in coords:
            k = (round(lon * 1e7), round(lat * 1e7))
            pts.append(k)
            if k not in nodes:
                nodes[k] = (lat, lon)
        g.ways_used += 1
        for a, b in zip(pts, pts[1:]):
            if a == b:
                continue
            lat1, lon1 = nodes[a]
            lat2, lon2 = nodes[b]
            d_m = haversine_m(lat1, lon1, lat2, lon2)
            if d_m < 0.01:
                continue
            edge = (round(d_m), round(d_m / vel))
            g.segments += 1
            if not reverse_only:
                adj.setdefault(a, []).append((b, edge[0], edge[1]))
            if not forward_only:
                adj.setdefault(b, []).append((a, edge[0], edge[1]))
    return g


# --------------------------------------------------------------------------
# Stage 4: snap + Dijkstra matrices
# --------------------------------------------------------------------------

class SnapIndex:
    def __init__(self, nodes: dict[tuple[int, int], tuple[float, float]],
                 cell_deg: float = 0.02):
        self.nodes = nodes
        self.cell = cell_deg
        self.grid: dict[tuple[int, int], list[tuple[int, int]]] = {}
        for k, (lat, lon) in nodes.items():
            self.grid.setdefault((int(lat / cell_deg), int(lon / cell_deg)),
                                 []).append(k)

    def nearest(self, lat: float, lon: float) -> tuple[tuple[int, int], float]:
        ci, cj = int(lat / self.cell), int(lon / self.cell)
        best_key: tuple[int, int] | None = None
        best_m = math.inf
        ring = 0
        while True:
            for i in range(ci - ring, ci + ring + 1):
                for j in range(cj - ring, cj + ring + 1):
                    if max(abs(i - ci), abs(j - cj)) != ring:
                        continue
                    for k in self.grid.get((i, j), ()):
                        la, lo = self.nodes[k]
                        d = haversine_m(lat, lon, la, lo)
                        if d < best_m:
                            best_m, best_key = d, k
            # Any node in a farther ring is at least ~ring*cell away minus
            # the within-cell offset; stop once that exceeds the best find.
            if best_key is not None and ring > 0 and \
                    (ring - 1) * self.cell * 111_000 > best_m:
                return best_key, best_m
            ring += 1
            if ring > 50:  # pragma: no cover - defensive
                raise RuntimeError(f"no road node near ({lat}, {lon})")


def dijkstra_by_time(
    g: Graph, src: tuple[int, int], targets: set[tuple[int, int]]
) -> dict[tuple[int, int], tuple[int, int]]:
    """Shortest paths by travel time; also returns distance along that path."""
    remaining = set(targets)
    best_time: dict[tuple[int, int], int] = {src: 0}
    best_dist: dict[tuple[int, int], int] = {src: 0}
    done: dict[tuple[int, int], tuple[int, int]] = {}
    pq: list[tuple[int, tuple[int, int]]] = [(0, src)]
    adj = g.adj
    while pq and remaining:
        t, u = heapq.heappop(pq)
        if u in done:
            continue
        done[u] = (t, best_dist[u])
        remaining.discard(u)
        for w, dm, ts in adj.get(u, ()):
            nt = t + ts
            if nt < best_time.get(w, math.inf):
                best_time[w] = nt
                best_dist[w] = best_dist[u] + dm
                heapq.heappush(pq, (nt, w))
    return done


# Worker-global graph for the parallel matrix stage (fork start method
# shares it copy-on-write; results are assembled back in source order, so
# parallelism cannot change the matrices).
_WORKER_GRAPH: Graph | None = None


def _dijkstra_task(src_idx: int, src_key: tuple[int, int],
                   target_keys: tuple[tuple[int, int], ...]):
    assert _WORKER_GRAPH is not None
    reached = dijkstra_by_time(_WORKER_GRAPH, src_key, set(target_keys))
    return src_idx, reached


def build_matrices(g: Graph, points: list[tuple[float, float]]):
    index = SnapIndex(g.nodes)
    snapped: list[tuple[int, int]] = []
    snap_m: list[float] = []
    for lat, lon in points:
        k, d = index.nearest(lat, lon)
        snapped.append(k)
        snap_m.append(d)
    targets = set(snapped)
    n = len(points)
    dist_m = [[0] * n for _ in range(n)]
    time_s = [[0] * n for _ in range(n)]

    def fill(i: int, reached: dict) -> None:
        for j, dst in enumerate(snapped):
            if dst not in reached:
                raise RuntimeError(f"no road path from point {i} to point {j}")
            time_s[i][j], dist_m[i][j] = reached[dst]

    workers = int(os.environ.get(
        "TAMWIN_MATRIX_WORKERS", str(min(4, os.cpu_count() or 1))))
    done_parallel = False
    if workers > 1:
        try:
            import multiprocessing as mp
            from concurrent.futures import ProcessPoolExecutor

            def init(graph: Graph) -> None:
                global _WORKER_GRAPH
                _WORKER_GRAPH = graph

            ctx = mp.get_context("fork")
            with ProcessPoolExecutor(
                max_workers=workers, mp_context=ctx,
                initializer=init, initargs=(g,),
            ) as ex:
                futures = [
                    ex.submit(_dijkstra_task, i, src, tuple(targets))
                    for i, src in enumerate(snapped)
                ]
                for fut in futures:
                    i, reached = fut.result()
                    fill(i, reached)
            done_parallel = True
        except Exception as exc:  # sequential fallback keeps the spike portable
            print(f"[matrix] parallel Dijkstra unavailable ({exc!r}); sequential")
    if not done_parallel:
        for i, src in enumerate(snapped):
            fill(i, dijkstra_by_time(g, src, targets))
    return dist_m, time_s, snap_m


# --------------------------------------------------------------------------
# Stage 5: OR-Tools VRP
# --------------------------------------------------------------------------

def solve_routes(dist_m, time_s, scenario: dict, time_limit_s: int):
    """Return (routes, start_times_s, status). Routes are drop node indices
    (1-based, 0 = depot) per vehicle, in visit order."""
    from ortools.constraint_solver import pywrapcp  # type: ignore

    drops = scenario["drops"]
    vehicles = scenario["vehicles"]
    n = 1 + len(drops)
    nveh = len(vehicles)
    service_s = int(scenario["service_time_min"]) * 60
    depot_open_s = int(scenario["depot"]["window_start_min"]) * 60
    depot_close_s = int(scenario["depot"]["window_end_min"]) * 60

    manager = pywrapcp.RoutingIndexManager(n, nveh, 0)
    routing = pywrapcp.RoutingModel(manager)

    def dist_cb(from_index: int, to_index: int) -> int:
        return dist_m[manager.IndexToNode(from_index)][manager.IndexToNode(to_index)]

    def time_cb(from_index: int, to_index: int) -> int:
        f = manager.IndexToNode(from_index)
        t = manager.IndexToNode(to_index)
        return time_s[f][t] + (service_s if f != 0 else 0)

    def kg_cb(from_index: int) -> int:
        node = manager.IndexToNode(from_index)
        return 0 if node == 0 else int(drops[node - 1]["demand_kg"])

    def m3_cb(from_index: int) -> int:
        node = manager.IndexToNode(from_index)
        return 0 if node == 0 else int(drops[node - 1]["demand_m3"])

    dist_idx = routing.RegisterTransitCallback(dist_cb)
    time_idx = routing.RegisterTransitCallback(time_cb)
    kg_idx = routing.RegisterUnaryTransitCallback(kg_cb)
    m3_idx = routing.RegisterUnaryTransitCallback(m3_cb)
    routing.SetArcCostEvaluatorOfAllVehicles(dist_idx)

    routing.AddDimensionWithVehicleTransitAndCapacity(
        [time_idx] * nveh, 6 * 3600, [depot_close_s] * nveh, False, "Time"
    )
    time_dim = routing.GetDimensionOrDie("Time")
    for loc in range(1, n):
        idx = manager.NodeToIndex(loc)
        time_dim.CumulVar(idx).SetRange(
            int(drops[loc - 1]["window_start_min"]) * 60,
            int(drops[loc - 1]["window_end_min"]) * 60,
        )
    for v in range(nveh):
        time_dim.CumulVar(routing.Start(v)).SetRange(depot_open_s, depot_close_s)
        time_dim.CumulVar(routing.End(v)).SetRange(depot_open_s, depot_close_s)

    routing.AddDimensionWithVehicleCapacity(
        kg_idx, 0, [int(v["capacity_kg"]) for v in vehicles], True, "WeightKg"
    )
    routing.AddDimensionWithVehicleCapacity(
        m3_idx, 0, [int(v["capacity_m3"]) for v in vehicles], True, "VolumeM3"
    )
    routing.AddDimensionWithVehicleCapacity(
        dist_idx, 0, [int(v["range_km"]) * 1000 for v in vehicles], True, "RangeM"
    )

    from ortools.constraint_solver import routing_enums_pb2  # type: ignore

    def enum_value(enum_type, name: str) -> int:
        return enum_type.DESCRIPTOR.enum_values_by_name[name].number

    params = pywrapcp.DefaultRoutingSearchParameters()
    params.first_solution_strategy = enum_value(
        routing_enums_pb2.FirstSolutionStrategy, "PATH_CHEAPEST_ARC"
    )
    params.local_search_metaheuristic = enum_value(
        routing_enums_pb2.LocalSearchMetaheuristic, "GUIDED_LOCAL_SEARCH"
    )
    try:
        params.time_limit.FromSeconds(time_limit_s)
    except Exception:
        params.time_limit.seconds = time_limit_s  # type: ignore[attr-defined]
    if hasattr(params, "random_seed"):
        params.random_seed = int(scenario.get("seed", 42))

    solution = routing.SolveWithParameters(params)
    if solution is None:
        return None, None, "FAIL"
    routes: list[list[int]] = []
    starts: list[int] = []
    for v in range(nveh):
        idx = routing.Start(v)
        starts.append(int(solution.Value(time_dim.CumulVar(idx))))
        route: list[int] = []
        while not routing.IsEnd(idx):
            node = manager.IndexToNode(idx)
            if node != 0:
                route.append(int(node))
            idx = int(solution.Value(routing.NextVar(idx)))
        routes.append(route)
    # pywrapcp RoutingModel status: 0 NOT_SOLVED, 1 SUCCESS,
    # 2 PARTIAL_SUCCESS_LOCAL_OPTIMUM_NOT_REACHED, 3 FAIL, 4 FAIL_TIMEOUT.
    status_names = {0: "NOT_SOLVED", 1: "SUCCESS", 2: "PARTIAL_SUCCESS",
                    3: "FAIL", 4: "FAIL_TIMEOUT", 5: "INVALID"}
    return routes, starts, status_names.get(routing.status(), f"status={routing.status()}")


def build_plan(scenario, dist_m, time_s, routes, starts) -> dict:
    service_s = int(scenario["service_time_min"]) * 60
    out_vehicles = []
    total_m = 0
    for veh, route, start_s in zip(scenario["vehicles"], routes, starts):
        stops = []
        cur_s = int(start_s)
        cur_node = 0
        route_m = 0
        load_kg = load_m3 = 0
        for node in route:
            leg_m = dist_m[cur_node][node]
            raw = cur_s + time_s[cur_node][node]
            win_start_s = int(scenario["drops"][node - 1]["window_start_min"]) * 60
            arrival_s = max(raw, win_start_s)
            route_m += leg_m
            stops.append({
                "drop_index": node,
                "label_fr": scenario["drops"][node - 1]["label_fr"],
                "arrival_s": arrival_s,
                "leg_distance_m": leg_m,
                "leg_time_s": time_s[cur_node][node],
            })
            load_kg += int(scenario["drops"][node - 1]["demand_kg"])
            load_m3 += int(scenario["drops"][node - 1]["demand_m3"])
            cur_s = arrival_s + service_s
            cur_node = node
        route_m += dist_m[cur_node][0]
        return_s = cur_s + time_s[cur_node][0]
        total_m += route_m
        out_vehicles.append({
            "plate": veh["plate"],
            "departure_s": int(start_s),
            "return_s": int(return_s),
            "route_distance_m": int(route_m),
            "load_kg": load_kg,
            "load_m3": load_m3,
            "stops": stops,
        })
    return {
        "seed": int(scenario.get("seed", 42)),
        "total_distance_m": int(total_m),
        "vehicles": out_vehicles,
    }


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------

def fmt_clock(s: int) -> str:
    return f"{s // 3600:02d}:{(s % 3600) // 60:02d}"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--prep", action="store_true",
                    help="force rebuild of the clipped highway extract")
    ap.add_argument("--time-limit", type=int, default=SOLVER_TIME_LIMIT_S)
    args = ap.parse_args()

    sys.path.insert(0, str(HERE))
    from verify import verify_plan  # noqa: E402

    scenario = json.loads((SPIKE_DIR / "scenario.json").read_text(encoding="utf-8"))
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    stages: dict[str, float] = {}

    t = time.perf_counter()
    pbf, extract_info = ensure_geofabrik_extract()
    geojsonseq = ensure_highways_geojsonseq(pbf, scenario["bbox"], args.prep)
    stages["prep_extract_and_clip_s"] = round(time.perf_counter() - t, 3)
    print(f"[prep] extract {extract_info['bytes']} bytes "
          f"sha256={str(extract_info['sha256'])[:16]}... "
          f"t={stages['prep_extract_and_clip_s']:.1f}s", flush=True)

    points = [(scenario["depot"]["lat"], scenario["depot"]["lng"])] + [
        (d["lat"], d["lng"]) for d in scenario["drops"]
    ]
    labels = [scenario["depot"]["label_fr"]] + [d["label_fr"] for d in scenario["drops"]]

    t = time.perf_counter()
    if geojsonseq is not None:
        graph = build_graph(iter_ways_geojsonseq(Path(geojsonseq)))
        graph_source = "osmium-tool geojsonseq highways"
    else:
        graph = build_graph(load_ways_pyosmium_fallback(pbf, scenario["bbox"]))
        graph_source = "pyosmium fallback over full PBF"
    stages["graph_build_s"] = round(time.perf_counter() - t, 3)
    print(f"[graph] source={graph_source} ways={graph.ways_used} "
          f"segments={graph.segments} nodes={len(graph.nodes)} "
          f"t={stages['graph_build_s']:.1f}s", flush=True)

    t = time.perf_counter()
    dist_m, time_s, snap_m = build_matrices(graph, points)
    stages["snap_and_matrix_s"] = round(time.perf_counter() - t, 3)
    print(f"[matrix] snap_m={[round(x) for x in snap_m]} "
          f"t={stages['snap_and_matrix_s']:.1f}s", flush=True)

    t = time.perf_counter()
    routes, starts, status = solve_routes(
        dist_m, time_s, scenario, args.time_limit
    )
    stages["solve_s"] = round(time.perf_counter() - t, 3)
    print(f"[solve] status={status} t={stages['solve_s']:.1f}s", flush=True)

    reproducible = False
    if routes is not None:
        t = time.perf_counter()
        routes2, starts2, _ = solve_routes(dist_m, time_s, scenario, args.time_limit)
        stages["solve_reproducibility_rerun_s"] = round(time.perf_counter() - t, 3)
        reproducible = routes2 == routes and starts2 == starts
        print(f"[solve] rerun identical={reproducible} "
              f"t={stages['solve_reproducibility_rerun_s']:.1f}s", flush=True)

    planning_s = (
        stages["graph_build_s"] + stages["snap_and_matrix_s"] + stages["solve_s"]
    )
    stages["planning_time_s"] = round(planning_s, 3)

    violations: list[str] = []
    plan_doc: dict = {
        "scenario": scenario["name"],
        "seed": scenario.get("seed", 42),
        "solver_status": status,
        "extract": extract_info,
        "graph": {
            "source": graph_source,
            "ways_used": graph.ways_used,
            "segments": graph.segments,
            "nodes": len(graph.nodes),
            "snap_m": [round(x, 1) for x in snap_m],
        },
        "labels": labels,
        "timings_s": stages,
        "planning_time_s": round(planning_s, 3),
        "under_60s": planning_s < 60,
        "reproducible_second_solve": reproducible,
    }
    if routes is not None and starts is not None:
        plan_doc.update(build_plan(scenario, dist_m, time_s, routes, starts))
        violations = verify_plan(scenario, dist_m, time_s, plan_doc)
    else:
        violations = ["OR-Tools found no feasible solution"]
    plan_doc["violations"] = violations
    plan_doc["verdict"] = (
        "PASS" if not violations and planning_s < 60 and reproducible else "FAIL"
    )

    (RESULTS_DIR / "plan.json").write_text(
        json.dumps(plan_doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    (RESULTS_DIR / "matrix.json").write_text(
        json.dumps({
            "labels": labels,
            "snap_m": [round(x, 1) for x in snap_m],
            "distance_m": dist_m,
            "time_s": time_s,
        }, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    print("\n=== PLAN ===")
    for v in plan_doc.get("vehicles", []):
        seq = " -> ".join(
            f"{s['label_fr']} @{fmt_clock(s['arrival_s'])}" for s in v["stops"]
        ) or "(unused)"
        print(f"{v['plate']}: dep {fmt_clock(v['departure_s'])} "
              f"ret {fmt_clock(v['return_s'])} {v['route_distance_m'] / 1000:.1f} km "
              f"load {v['load_kg']} kg / {v['load_m3']} m3 | {seq}")
    print(f"planning_time_s={planning_s:.2f} (<60: {planning_s < 60}) "
          f"prep_time_s={stages['prep_extract_and_clip_s']:.2f}")
    print(f"reproducible={reproducible} violations={violations}")
    print(f"VERDICT (AC-4 spike): {plan_doc['verdict']}")
    return 0 if plan_doc["verdict"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
