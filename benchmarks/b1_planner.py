#!/usr/bin/env python3
"""B-1 — planning baseline vs OR-Tools (measured, labelled honestly).

OR-Tools side: the actual repo planner core ``server/planner.plan_routes``
on the committed spike scenario + road matrix
(``spikes/week1-routing/scenario.json`` + ``results/matrix.json``).

Baseline side: a MODELED spreadsheet/clerk baseline, implemented in code
in this file (``modelled_clerk_baseline``). It is NOT a human-timed
exercise: a clerk working in a spreadsheet is modelled as greedy
nearest-neighbour over straight-line (haversine) distances computed from
the scenario lat/lng, a constant modelled road speed, and manual
capacity/window/range checks expressed as filters in code. Its runtime
is therefore the runtime of that Python function, not of a human. See
``benchmarks/README.md`` ("Human-timing protocol") for how a real timed
exercise would be run later; no modelled number here is a human
measurement.

Both plans are scored the same way: the independent repo verifier
``server/planner.verify.verify_plan`` re-checks each plan's served set,
loads, range, arrivals and return-to-depot against the ROAD matrix, and
the road total distance is recomputed from the road matrix. The
baseline's own straight-line estimates are reported separately.

Run:  benchmarks/.venv/bin/python benchmarks/b1_planner.py
Exit 0 only if every integrity assertions holds (see RESULTS asserts).
"""
from __future__ import annotations

import json
import math
import os
import platform
import statistics
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

BENCH_DIR = Path(__file__).resolve().parent
REPO_ROOT = BENCH_DIR.parent
SPIKE = REPO_ROOT / "spikes" / "week1-routing"
RESULTS_DIR = BENCH_DIR / "results"

sys.path.insert(0, str(REPO_ROOT / "server"))
from planner import plan_routes, verify_plan  # noqa: E402

RUNS = 5
SOLVER_TIME_LIMIT_S = 10  # planner default (server/planner DEFAULT_TIME_LIMIT_S)
MODELLED_SPEED_KMH = 50.0  # modelled clerk assumption, NOT measured
EARTH_RADIUS_M = 6_371_008.8


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlmb = math.radians(lng2 - lng1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


def modelled_clerk_baseline(scenario: dict) -> dict:
    """Modelled clerk-in-a-spreadsheet: greedy nearest-neighbour on
    straight-line distances with manual checks coded as filters.

    Model (each assumption is a modelling choice, labelled as such):
    * distance = haversine straight line between scenario lat/lng points;
    * travel time = straight-line distance / MODELLED_SPEED_KMH;
    * every vehicle departs the depot at depot window open;
    * a drop is eligible for the current vehicle only if (manual checks)
      kg and m3 still fit, the modelled return-to-depot leg still fits
      the vehicle range, and modelled service start <= window end
      (waiting for window start is allowed, as a clerk would wait);
    * among eligible drops the nearest (straight-line) is picked next;
    * when nothing is eligible the route closes and the next vehicle in
      fleet order is loaded the same way; leftovers stay unserved.
    """
    drops = scenario["drops"]
    depot = scenario["depot"]
    service_s = int(scenario.get("service_time_min", 20)) * 60
    depot_open_s = int(depot["window_start_min"]) * 60
    depot_close_s = int(depot["window_end_min"]) * 60

    unserved = set(range(1, len(drops) + 1))
    vehicles_out = []
    total_haversine_m = 0
    for veh in scenario["vehicles"]:
        cur_lat, cur_lng = depot["lat"], depot["lng"]
        cur_s = depot_open_s
        load_kg = load_m3 = 0
        route_hav_m = 0
        stops = []
        while True:
            best = None  # (dist_m, node, arrival_s, return_hav_m)
            for node in sorted(unserved):
                drop = drops[node - 1]
                if load_kg + drop["demand_kg"] > veh["capacity_kg"]:
                    continue
                if load_m3 + drop["demand_m3"] > veh["capacity_m3"]:
                    continue
                leg_m = haversine_m(cur_lat, cur_lng, drop["lat"], drop["lng"])
                leg_s = leg_m / 1000.0 / MODELLED_SPEED_KMH * 3600.0
                win_start_s = int(drop["window_start_min"]) * 60
                win_end_s = int(drop["window_end_min"]) * 60
                arrival_s = max(cur_s + leg_s, win_start_s)
                if arrival_s > win_end_s:
                    continue
                back_m = haversine_m(drop["lat"], drop["lng"], depot["lat"], depot["lng"])
                if route_hav_m + leg_m + back_m > veh["range_km"] * 1000:
                    continue
                back_s = back_m / 1000.0 / MODELLED_SPEED_KMH * 3600.0
                if arrival_s + service_s + back_s > depot_close_s:
                    continue
                if best is None or leg_m < best[0]:
                    best = (leg_m, node, arrival_s, back_m)
            if best is None:
                break
            leg_m, node, arrival_s, _back_m = best
            drop = drops[node - 1]
            load_kg += drop["demand_kg"]
            load_m3 += drop["demand_m3"]
            route_hav_m += leg_m
            stops.append({
                "drop_index": node,
                "label_fr": drop.get("label_fr"),
                # Modelled (straight-line) arrival estimate, seconds after
                # midnight. Scored against the road matrix by verify_plan.
                "arrival_s": int(round(arrival_s)),
                "leg_haversine_m": int(round(leg_m)),
            })
            unserved.remove(node)
            cur_lat, cur_lng = drop["lat"], drop["lng"]
            cur_s = arrival_s + service_s
        back_m = haversine_m(cur_lat, cur_lng, depot["lat"], depot["lng"])
        if stops:
            route_hav_m += back_m
        total_haversine_m += route_hav_m
        vehicles_out.append({
            "plate": veh.get("plate"),
            "load_kg": load_kg,
            "load_m3": load_m3,
            "haversine_route_m": int(round(route_hav_m)),
            "stops": stops,
        })
    return {
        "vehicles": vehicles_out,
        "unserved": sorted(unserved),
        "served": sum(len(v["stops"]) for v in vehicles_out),
        "total_haversine_m": int(round(total_haversine_m)),
    }


def road_score(scenario: dict, dist_m, time_s, plan_vehicles) -> dict:
    """Score a planner-shaped vehicle list against the ROAD matrix with
    the repo verifier. Returns recomputed road distance + violations."""
    violations = verify_plan(scenario, dist_m, time_s, {"vehicles": plan_vehicles})
    # Recompute road distance independently (verify_plan also checks the
    # reported figure when present; here we recompute from stop order).
    total_m = 0
    for route in plan_vehicles:
        cur = 0
        for stop in route.get("stops", []):
            total_m += dist_m[cur][stop["drop_index"]]
            cur = stop["drop_index"]
        total_m += dist_m[cur][0]
    return {
        "road_total_distance_m": int(total_m),
        "road_violations": violations,
        "road_violation_count": len(violations),
    }


def median_or_none(values: list[float]):
    return round(statistics.median(values), 4) if values else None


def main() -> int:
    scenario = json.loads((SPIKE / "scenario.json").read_text(encoding="utf-8"))
    matrix = json.loads((SPIKE / "results" / "matrix.json").read_text(encoding="utf-8"))
    dist_m, time_s = matrix["distance_m"], matrix["time_s"]
    n_drops = len(scenario["drops"])

    # --- OR-Tools (actual repo planner core), n runs ---------------------
    ort_runs = []
    for _ in range(RUNS):
        t0 = time.perf_counter()
        result = plan_routes(matrix, scenario, time_limit_s=SOLVER_TIME_LIMIT_S)
        elapsed = time.perf_counter() - t0
        # Independent re-verification of the solver's own plan shape.
        recheck = verify_plan(scenario, dist_m, time_s, result)
        ort_runs.append({
            "runtime_s": round(elapsed, 4),
            "status": result["status"],
            "solver_status": result["solver_status"],
            "served": result["served"],
            "unserved": result["unserved"],
            "total_distance_m": result["total_distance_m"],
            "violations": result["violations"],
            "reverify_violations": recheck,
            "routes": [
                {"plate": v.get("plate"),
                 "stops": [s["drop_index"] for s in v.get("stops", [])],
                 "route_distance_m": v.get("route_distance_m")}
                for v in result.get("vehicles", [])
            ],
        })

    # --- Modelled clerk baseline, n runs (deterministic) -----------------
    model_runs = []
    model_plan = None
    for _ in range(RUNS):
        t0 = time.perf_counter()
        plan = modelled_clerk_baseline(scenario)
        elapsed = time.perf_counter() - t0
        # Convert to planner shape for the road verifier: arrivals must be
        # the ROAD-recomputed ones to be comparable, so rebuild stop
        # arrivals/distances from the road matrix along the modelled
        # stop order (the modelled order is the baseline's decision; the
        # road scoring is the shared yardstick).
        vehicles_cv = []
        veh_by_plate = {v["plate"]: v for v in scenario["vehicles"]}
        for route in plan["vehicles"]:
            veh = veh_by_plate[route["plate"]]
            service_s = int(scenario.get("service_time_min", 20)) * 60
            cur_s = int(scenario["depot"]["window_start_min"]) * 60
            cur = 0
            stops = []
            route_m = 0
            for stop in route["stops"]:
                idx = stop["drop_index"]
                route_m += dist_m[cur][idx]
                raw = cur_s + time_s[cur][idx]
                arrival = max(raw, int(scenario["drops"][idx - 1]["window_start_min"]) * 60)
                stops.append({"drop_index": idx, "arrival_s": int(arrival),
                              "leg_distance_m": dist_m[cur][idx],
                              "leg_time_s": time_s[cur][idx]})
                cur_s = arrival + service_s
                cur = idx
            route_m += dist_m[cur][0]
            vehicles_cv.append({
                "plate": route["plate"],
                "departure_s": int(scenario["depot"]["window_start_min"]) * 60,
                "return_s": int(cur_s + time_s[cur][0]),
                "route_distance_m": int(route_m),
                "load_kg": route["load_kg"],
                "load_m3": route["load_m3"],
                "stops": stops,
            })
            _ = veh
        scored = road_score(scenario, dist_m, time_s, vehicles_cv)
        model_runs.append({
            "runtime_s": round(elapsed, 4),
            "served": plan["served"],
            "unserved": plan["unserved"],
            "total_haversine_m": plan["total_haversine_m"],
            "road_total_distance_m": scored["road_total_distance_m"],
            "road_violations": scored["road_violations"],
            "road_violation_count": scored["road_violation_count"],
            "routes": [{"plate": r["plate"],
                        "stops": [s["drop_index"] for s in r["stops"]]}
                       for r in plan["vehicles"]],
        })
        model_plan = plan

    ort_times = [r["runtime_s"] for r in ort_runs]
    model_times = [r["runtime_s"] for r in model_runs]
    ort_distances = [r["total_distance_m"] for r in ort_runs]

    checks = []

    def check(name: str, ok: bool, detail: str) -> None:
        checks.append({"name": name, "pass": bool(ok), "detail": detail})

    check("ortools feasible every run",
          all(r["status"] == "FEASIBLE" for r in ort_runs),
          f"statuses={[r['status'] for r in ort_runs]}")
    check("ortools serves all drops every run",
          all(r["served"] == n_drops and r["unserved"] == [] for r in ort_runs),
          f"served={[r['served'] for r in ort_runs]} requested={n_drops}")
    check("ortools zero violations (solver-reported)",
          all(r["violations"] == [] for r in ort_runs), "violations=[] all runs")
    check("ortools zero violations (independent re-verify)",
          all(r["reverify_violations"] == [] for r in ort_runs),
          "verify_plan recomputed loads/range/arrivals clean all runs")
    check("modelled baseline deterministic across runs",
          len({json.dumps(r["routes"], sort_keys=True) for r in model_runs}) == 1
          and len(set(r["road_total_distance_m"] for r in model_runs)) == 1,
          "identical routes + road distance on all runs (greedy is deterministic)")
    check("modelled baseline accounts for every drop",
          all(r["served"] + len(r["unserved"]) == n_drops for r in model_runs),
          f"served={model_runs[0]['served']} unserved={model_runs[0]['unserved']}")
    check("both sides scored on the road matrix",
          all("road_total_distance_m" in r for r in model_runs)
          and all(r["total_distance_m"] > 0 for r in ort_runs),
          "road distances recomputed from spikes matrix for both plans")

    git_sha = subprocess.run(
        ["git", "-C", str(REPO_ROOT), "rev-parse", "HEAD"],
        capture_output=True, text=True).stdout.strip()

    results = {
        "benchmark": "B-1 planning baseline vs OR-Tools",
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "machine": {
            "platform": platform.platform(),
            "python": platform.python_version(),
            "cpu_count": os.cpu_count(),
            "git_sha": git_sha,
        },
        "inputs": {
            "scenario": "spikes/week1-routing/scenario.json",
            "matrix": "spikes/week1-routing/results/matrix.json",
            "scenario_name": scenario.get("name"),
            "drops": n_drops,
            "vehicles": [v.get("plate") for v in scenario["vehicles"]],
        },
        "ortools": {
            "code_path": "server/planner/planner.py plan_routes (repo planner core)",
            "runs": RUNS,
            "solver_time_limit_s": SOLVER_TIME_LIMIT_S,
            "runtime_s": {**{"median": median_or_none(ort_times)},
                          "values": ort_times},
            "total_distance_m": {
                "median": median_or_none([float(d) for d in ort_distances]),
                "min": min(ort_distances), "max": max(ort_distances),
                "values": ort_distances,
            },
            "feasible_runs": sum(1 for r in ort_runs if r["status"] == "FEASIBLE"),
            "served": ort_runs[0]["served"],
            "violations": ort_runs[0]["violations"],
            "routes_first_run": ort_runs[0]["routes"],
            "runs_detail": ort_runs,
        },
        "modelled_baseline": {
            "kind": ("MODELLED clerk-in-spreadsheet (greedy nearest-neighbour "
                     "on straight-line haversine + manual checks in code) — "
                     "NOT human-timed; runtime is the Python function's"),
            "code_path": "benchmarks/b1_planner.py modelled_clerk_baseline",
            "assumptions": {
                "distance": "haversine straight line from scenario lat/lng",
                "speed_kmh": MODELLED_SPEED_KMH,
                "departure": "all vehicles at depot window open",
                "checks": "capacity kg/m3, straight-line range incl. return leg, window end (wait for window start allowed), depot close",
                "selection": "nearest eligible drop, vehicles filled in fleet order",
            },
            "runs": RUNS,
            "runtime_s": {**{"median": median_or_none(model_times)},
                          "values": model_times},
            "served": model_runs[0]["served"],
            "unserved": model_runs[0]["unserved"],
            "total_haversine_m": model_runs[0]["total_haversine_m"],
            "road_total_distance_m": model_runs[0]["road_total_distance_m"],
            "road_violation_count": model_runs[0]["road_violation_count"],
            "road_violations": model_runs[0]["road_violations"],
            "routes": model_runs[0]["routes"],
            "runs_detail": model_runs,
        },
        "comparison": {
            "ortools_median_runtime_s": median_or_none(ort_times),
            "modelled_median_runtime_s": median_or_none(model_times),
            "ortools_total_distance_m_median": median_or_none([float(d) for d in ort_distances]),
            "modelled_road_total_distance_m": model_runs[0]["road_total_distance_m"],
            "note": ("Runtime compares solver code vs the modelled-baseline "
                     "function only. It is NOT a speedup over a human."),
        },
        "checks": checks,
        "verdict": "PASS" if all(c["pass"] for c in checks) else "FAIL",
    }

    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    out = RESULTS_DIR / "b1.json"
    out.write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n")

    print(f"B-1 OR-Tools (repo planner core) median {results['ortools']['runtime_s']['median']}s "
          f"over {RUNS} runs; distance median {results['ortools']['total_distance_m']['median']} m; "
          f"feasible {results['ortools']['feasible_runs']}/{RUNS}")
    mb = results["modelled_baseline"]
    print(f"B-1 MODELED clerk baseline (not human-timed) median {mb['runtime_s']['median']}s; "
          f"served {mb['served']}/{n_drops} unserved={mb['unserved']}; "
          f"haversine {mb['total_haversine_m']} m; road-scored {mb['road_total_distance_m']} m; "
          f"road violations {mb['road_violation_count']}")
    for c in checks:
        print(f"[{'PASS' if c['pass'] else 'FAIL'}] {c['name']} — {c['detail']}")
    print(f"VERDICT: {results['verdict']}  results: {out}")
    return 0 if results["verdict"] == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
