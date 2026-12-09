"""OR-Tools capacitated VRP core, adapted from the week-1 routing spike
(``spikes/week1-routing/src/plan.py`` stages 5-6: ``solve_routes`` +
``build_plan``). Graph building / snap / Dijkstra (spike stages 1-4) stay
spike-side; this module consumes a prepared matrix.

Public entry point: :func:`plan_routes`.

Result contract (plain dicts, JSON-serialisable)::

    {
      "status": "FEASIBLE" | "INFEASIBLE",
      "reason": str | None,          # why INFEASIBLE, when applicable
      "seed": int,                   # provenance only (see note below)
      "solver_status": str,          # OR-Tools status name, or a local tag
      "requested": int, "served": int,
      "unserved": [drop_index, ...], # 1-based; [] iff FEASIBLE
      "total_distance_m": int,
      "violations": [str, ...],      # verifier output, or one entry per
                                     # unserved drop on early-exit paths;
                                     # [] iff FEASIBLE
      "snap_m": [float, ...] | None, # carried through from the matrix
      "vehicles": [
        {"vehicle_id": ..., "plate": ...,
         "departure_s": int, "return_s": int, "route_distance_m": int,
         "load_kg": number, "load_m3": number,
         "stops": [{"drop_index": int, "drop_point_id": ..., "label_fr": ...,
                    "arrival_s": int, "leg_distance_m": int, "leg_time_s": int,
                    "load_kg_after": number, "load_m3_after": number}]},
        ...
      ],
    }

Honesty rules:

* ``FEASIBLE`` means every requested drop is served exactly once AND the
  independent verifier (:mod:`.verify`) recomputed loads / range /
  arrivals with zero violations. A solver plan that fails verification is
  reported ``INFEASIBLE`` with the violations attached -- never silently
  dropped stops, never a partial plan dressed as success.
* ``INFEASIBLE`` (demand over fleet capacity, a single drop heavier than
  every vehicle, no vehicles, or the solver finding no feasible routing)
  reports every drop as unserved, with one ``violations`` entry per
  unserved drop, so ``violations`` is non-empty exactly when the status
  is ``INFEASIBLE``. Nothing is persisted by this core.
* Empty request list (no drops) is ``FEASIBLE`` with zero served: there
  is nothing to route, and that is not a failure.

Determinism (empirical, not a solver guarantee): the search strategies
are fixed (PATH_CHEAPEST_ARC first solution + GUIDED_LOCAL_SEARCH) and
input order is preserved, exactly as in the spike. OR-Tools 9.15 exposes
no ``random_seed`` for these strategies, so ``scenario["seed"]`` is
recorded verbatim but intentionally does not drive any RNG. Two runs on
the same machine/OR-Tools build returned byte-identical routes in the
spike harness and in this module's tests; a different version or machine
may legitimately return a different (still verified-feasible) plan.

Scaling: OR-Tools dimensions are integers. Integral demands/capacities
(the spike scenario) are passed through unchanged, preserving the spike
code path exactly. Fractional kg/m3 values (contracts section 1.1 stores
them as REAL) are scaled by 1000 (kg -> g, m3 -> litres) per dimension so
feasibility semantics are preserved without truncation.
"""
from __future__ import annotations

import math

from .verify import verify_plan

DEFAULT_TIME_LIMIT_S = 10
_SCALE = 1000

# Hardening (repo-hardening audit B5): bound planner inputs so a reachable
# client cannot force unbounded O(n^2) parsing/validation before the
# solver time cap applies.
MAX_NODES = 256
MAX_DROPS = MAX_NODES - 1
MAX_VEHICLES = 100


def _is_integral(values) -> bool:
    return all(v == int(v) for v in values)


def _scale_for(values) -> int:
    return 1 if _is_integral(values) else _SCALE


def _finite_number(value, label: str):
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or not math.isfinite(value)
    ):
        raise ValueError(f"{label} must be a finite number")
    return value


def _extract_matrix(matrix: dict):
    """Return (dist_m, time_s, snap_m) from a spike-shaped matrix dict."""
    try:
        dist_m = matrix["distance_m"]
        time_s = matrix["time_s"]
    except (KeyError, TypeError) as exc:
        raise ValueError(
            "matrix must be a dict with 'distance_m' and 'time_s' "
            "(spike results/matrix.json shape)"
        ) from exc
    if not isinstance(dist_m, list) or not isinstance(time_s, list):
        raise ValueError("matrix distance_m and time_s must be lists of rows")
    n = len(dist_m)
    if n == 0 or any(len(row) != n for row in dist_m):
        raise ValueError("matrix distance_m must be a non-empty square matrix")
    if n > MAX_NODES:
        raise ValueError(f"matrix must have at most {MAX_NODES} nodes (got {n})")
    if len(time_s) != n or any(len(row) != n for row in time_s):
        raise ValueError("matrix time_s must have the same shape as distance_m")
    for name, mat in (("distance_m", dist_m), ("time_s", time_s)):
        for row in mat:
            for value in row:
                _finite_number(value, f"matrix {name} entry")
                if value < 0:
                    raise ValueError(f"matrix {name} entries must be >= 0")
    return dist_m, time_s, matrix.get("snap_m")


def _validate_scenario(scenario: dict, n_nodes: int) -> None:
    drops = scenario.get("drops")
    vehicles = scenario.get("vehicles")
    depot = scenario.get("depot")
    if not isinstance(drops, list) or not isinstance(vehicles, list) or not depot:
        raise ValueError("scenario requires 'depot', 'drops' list and 'vehicles' list")
    if len(drops) > MAX_DROPS:
        raise ValueError(f"scenario must have at most {MAX_DROPS} drops (got {len(drops)})")
    if len(vehicles) > MAX_VEHICLES:
        raise ValueError(
            f"scenario must have at most {MAX_VEHICLES} vehicles (got {len(vehicles)})"
        )
    if "seed" in scenario and scenario["seed"] is not None:
        _finite_number(scenario["seed"], "scenario seed")
    _finite_number(depot["window_start_min"], "depot window_start_min")
    _finite_number(depot["window_end_min"], "depot window_end_min")
    if n_nodes != 1 + len(drops):
        raise ValueError(
            f"matrix is {n_nodes}x{n_nodes} but scenario has {len(drops)} drops "
            f"(expected a {1 + len(drops)}x{1 + len(drops)} matrix)"
        )
    if int(depot["window_start_min"]) >= int(depot["window_end_min"]):
        raise ValueError("depot window_start_min must be < window_end_min")
    for i, drop in enumerate(drops):
        _finite_number(drop["demand_kg"], f"drop {i + 1} demand_kg")
        _finite_number(drop["demand_m3"], f"drop {i + 1} demand_m3")
        _finite_number(drop["window_start_min"], f"drop {i + 1} window_start_min")
        _finite_number(drop["window_end_min"], f"drop {i + 1} window_end_min")
        if drop["demand_kg"] < 0 or drop["demand_m3"] < 0:
            raise ValueError(f"drop {i + 1}: demand_kg/demand_m3 must be >= 0")
        if int(drop["window_start_min"]) >= int(drop["window_end_min"]):
            raise ValueError(f"drop {i + 1}: window_start_min must be < window_end_min")
    for veh in vehicles:
        _finite_number(veh["capacity_kg"], "vehicle capacity_kg")
        _finite_number(veh["capacity_m3"], "vehicle capacity_m3")
        _finite_number(veh["range_km"], "vehicle range_km")
        if veh["capacity_kg"] <= 0 or veh["capacity_m3"] <= 0 or veh["range_km"] <= 0:
            raise ValueError(
                f"vehicle {veh.get('plate', veh.get('vehicle_id'))!r}: "
                "capacity_kg, capacity_m3 and range_km must be > 0"
            )


def _solve(dist_m, time_s, scenario: dict, time_limit_s: int):
    """Spike ``solve_routes`` adapted: returns (routes, starts, status)."""
    from ortools.constraint_solver import pywrapcp  # type: ignore

    drops = scenario["drops"]
    vehicles = scenario["vehicles"]
    n = 1 + len(drops)
    nveh = len(vehicles)
    service_s = int(scenario.get("service_time_min", 20)) * 60
    depot_open_s = int(scenario["depot"]["window_start_min"]) * 60
    depot_close_s = int(scenario["depot"]["window_end_min"]) * 60

    kg_scale = _scale_for(
        [d["demand_kg"] for d in drops] + [v["capacity_kg"] for v in vehicles]
    )
    m3_scale = _scale_for(
        [d["demand_m3"] for d in drops] + [v["capacity_m3"] for v in vehicles]
    )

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
        return 0 if node == 0 else int(drops[node - 1]["demand_kg"] * kg_scale)

    def m3_cb(from_index: int) -> int:
        node = manager.IndexToNode(from_index)
        return 0 if node == 0 else int(drops[node - 1]["demand_m3"] * m3_scale)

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
        kg_idx, 0, [int(v["capacity_kg"] * kg_scale) for v in vehicles], True, "WeightKg"
    )
    routing.AddDimensionWithVehicleCapacity(
        m3_idx, 0, [int(v["capacity_m3"] * m3_scale) for v in vehicles], True, "VolumeM3"
    )
    routing.AddDimensionWithVehicleCapacity(
        dist_idx, 0,
        [int(round(float(v["range_km"]) * 1000)) for v in vehicles],
        True, "RangeM",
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
    # OR-Tools 9.15 exposes no random_seed for these strategies; the spike
    # probed for it defensively. Kept verbatim on purpose: the scenario
    # seed is provenance, never a promised RNG control.
    if hasattr(params, "random_seed"):
        params.random_seed = int(scenario.get("seed", 42))

    solution = routing.SolveWithParameters(params)
    status_names = {0: "NOT_SOLVED", 1: "SUCCESS", 2: "PARTIAL_SUCCESS",
                    3: "FAIL", 4: "FAIL_TIMEOUT", 5: "INVALID"}
    status = status_names.get(routing.status(), f"status={routing.status()}")
    if solution is None:
        return None, None, status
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
    return routes, starts, status


def _build_plan(scenario, dist_m, time_s, routes, starts) -> dict:
    """Spike ``build_plan`` adapted, plus per-stop cumulative loads
    (contracts section 5.6: PlanStop load = cumulative after the stop)."""
    service_s = int(scenario.get("service_time_min", 20)) * 60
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
            drop = scenario["drops"][node - 1]
            win_start_s = int(drop["window_start_min"]) * 60
            arrival_s = max(raw, win_start_s)
            route_m += leg_m
            load_kg += drop["demand_kg"]
            load_m3 += drop["demand_m3"]
            stop = {
                "drop_index": node,
                "arrival_s": arrival_s,
                "leg_distance_m": leg_m,
                "leg_time_s": time_s[cur_node][node],
                "load_kg_after": load_kg,
                "load_m3_after": load_m3,
            }
            if "drop_point_id" in drop:
                stop["drop_point_id"] = drop["drop_point_id"]
            if "label_fr" in drop:
                stop["label_fr"] = drop["label_fr"]
            stops.append(stop)
            cur_s = arrival_s + service_s
            cur_node = node
        route_m += dist_m[cur_node][0]
        return_s = cur_s + time_s[cur_node][0]
        total_m += route_m
        out_entry = {
            "departure_s": int(start_s),
            "return_s": int(return_s),
            "route_distance_m": int(route_m),
            "load_kg": load_kg,
            "load_m3": load_m3,
            "stops": stops,
        }
        if "vehicle_id" in veh:
            out_entry["vehicle_id"] = veh["vehicle_id"]
        # Spike plans key vehicles by plate; keep plate present even when
        # the caller identified the vehicle by id only.
        out_entry["plate"] = veh.get("plate", veh.get("vehicle_id"))
        out_vehicles.append(out_entry)
    return {"total_distance_m": int(total_m), "vehicles": out_vehicles}


def _empty_vehicle_entries(scenario) -> list[dict]:
    """Unused-vehicle entries for the zero-drop case (depart at depot open,
    no stops, zero distance) so callers always see the full fleet shape."""
    depot_open_s = int(scenario["depot"]["window_start_min"]) * 60
    entries = []
    for veh in scenario["vehicles"]:
        entry = {
            "departure_s": depot_open_s,
            "return_s": depot_open_s,
            "route_distance_m": 0,
            "load_kg": 0,
            "load_m3": 0,
            "stops": [],
        }
        if "vehicle_id" in veh:
            entry["vehicle_id"] = veh["vehicle_id"]
        entry["plate"] = veh.get("plate", veh.get("vehicle_id"))
        entries.append(entry)
    return entries


def _unserved_violations(drops, reason: str) -> list[str]:
    """One violation entry per unserved drop for early-exit INFEASIBLE
    paths (no vehicles / capacity precheck / solver found nothing).

    These are not verifier output -- no plan was built to verify -- so
    they name each drop and why it was not served, keeping the contract
    ``violations == []`` iff ``FEASIBLE`` honest.
    """
    violations = []
    for i, drop in enumerate(drops):
        label = drop.get("label_fr", drop.get("drop_point_id", i + 1))
        violations.append(f"drop {i + 1} ({label}): unserved - {reason}")
    return violations


def plan_routes(matrix: dict, scenario: dict,
                time_limit_s: int = DEFAULT_TIME_LIMIT_S) -> dict:
    """Plan routes for ``scenario`` over the prepared ``matrix``.

    ``matrix`` is a spike-shaped dict (``distance_m`` / ``time_s``, node 0 =
    depot, 1..n = drops in scenario order; ``snap_m`` carried through when
    present). ``scenario`` is the spike ``scenario.json`` shape with
    demand carried explicitly per drop (``demand_kg`` / ``demand_m3``).

    Returns the result dict documented in the module docstring. Raises
    ``ValueError`` for malformed inputs (shape mismatches, invalid windows
    or capacities) -- callers at the future endpoint layer map that to
    ``422 ERR_PLAN_INPUT`` (contracts section 5.5).
    """
    dist_m, time_s, snap_m = _extract_matrix(matrix)
    _validate_scenario(scenario, len(dist_m))

    drops = scenario["drops"]
    vehicles = scenario["vehicles"]
    n_drops = len(drops)
    seed = int(scenario.get("seed", 42))
    base = {
        "seed": seed,
        "requested": n_drops,
        "snap_m": snap_m,
    }

    if n_drops == 0:
        return {
            **base,
            "status": "FEASIBLE",
            "reason": None,
            "solver_status": "EMPTY_REQUEST",
            "served": 0,
            "unserved": [],
            "total_distance_m": 0,
            "violations": [],
            "vehicles": _empty_vehicle_entries(scenario),
        }

    if not vehicles:
        return {
            **base,
            "status": "INFEASIBLE",
            "reason": "no vehicles available for requested drops",
            "solver_status": "NO_VEHICLES",
            "served": 0,
            "unserved": list(range(1, n_drops + 1)),
            "total_distance_m": 0,
            "violations": _unserved_violations(
                drops, "no vehicles available for requested drops"
            ),
            "vehicles": [],
        }

    total_kg = sum(d["demand_kg"] for d in drops)
    total_m3 = sum(d["demand_m3"] for d in drops)
    fleet_kg = sum(v["capacity_kg"] for v in vehicles)
    fleet_m3 = sum(v["capacity_m3"] for v in vehicles)
    over = []
    if total_kg > fleet_kg:
        over.append(f"total demand {total_kg} kg > fleet capacity {fleet_kg} kg")
    if total_m3 > fleet_m3:
        over.append(f"total demand {total_m3} m3 > fleet capacity {fleet_m3} m3")
    if over:
        return {
            **base,
            "status": "INFEASIBLE",
            "reason": "; ".join(over),
            "solver_status": "CAPACITY_PRECHECK",
            "served": 0,
            "unserved": list(range(1, n_drops + 1)),
            "total_distance_m": 0,
            "violations": _unserved_violations(drops, "; ".join(over)),
            "vehicles": _empty_vehicle_entries(scenario),
        }

    routes, starts, solver_status = _solve(dist_m, time_s, scenario, time_limit_s)
    if routes is None or starts is None:
        return {
            **base,
            "status": "INFEASIBLE",
            "reason": "OR-Tools found no feasible routing for the given "
                      "capacities, ranges and time windows",
            "solver_status": solver_status,
            "served": 0,
            "unserved": list(range(1, n_drops + 1)),
            "total_distance_m": 0,
            "violations": _unserved_violations(
                drops,
                "OR-Tools found no feasible routing for the given "
                "capacities, ranges and time windows",
            ),
            "vehicles": _empty_vehicle_entries(scenario),
        }

    built = _build_plan(scenario, dist_m, time_s, routes, starts)
    violations = verify_plan(scenario, dist_m, time_s, built)
    served = sum(len(v["stops"]) for v in built["vehicles"])
    if violations:
        # Never report an unverified plan as feasible (contracts 5.7).
        return {
            **base,
            "status": "INFEASIBLE",
            "reason": "solver plan failed independent verification",
            "solver_status": solver_status,
            "served": served,
            "unserved": list(range(1, n_drops + 1)),
            "total_distance_m": built["total_distance_m"],
            "violations": violations,
            "vehicles": built["vehicles"],
        }

    return {
        **base,
        "status": "FEASIBLE",
        "reason": None,
        "solver_status": solver_status,
        "served": served,
        "unserved": [],
        "total_distance_m": built["total_distance_m"],
        "violations": [],
        "vehicles": built["vehicles"],
    }
