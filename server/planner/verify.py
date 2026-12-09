"""Independent plan verification, adapted from the week-1 routing spike
(``spikes/week1-routing/src/verify.py``).

Pure functions over plain dicts/lists (scenario, matrices, plan) so the
checks can be unit-tested without OSM data or OR-Tools. The verifier
recomputes loads, route distances and arrival times from the matrices
instead of trusting the solver output.

Adaptations vs the spike verifier (behaviour preserved, inputs wider):
* demands/capacities may be floats (the spike cast to ``int``); sums and
  comparisons now use the raw numeric values;
* a vehicle may be keyed by ``vehicle_id`` (contracts section 5.5 shape)
  instead of / in addition to ``plate``;
* when a route reports ``load_kg`` / ``load_m3``, they must match the
  recomputed sums (the spike only checked arrivals and distance).
"""
from __future__ import annotations


def verify_plan(
    scenario: dict,
    dist_m: list[list[int]],
    time_s: list[list[int]],
    plan: dict,
) -> list[str]:
    """Return a list of violation strings; empty list means the plan passes.

    Checks:
    1. every drop served exactly once, no unknown drops;
    2. per-vehicle kg and m3 loads within capacity;
    3. per-vehicle route distance within range_km;
    4. recomputed arrival/service-start times inside each drop window,
       and return to depot inside the depot window;
    5. plan-reported stop arrivals / loads / route distance match
       recomputation (when reported).
    Node indexing: 0 = depot, 1..n = drops in scenario order.
    Plan stops carry "drop_index" (1-based node index) and "arrival_s".
    """
    violations: list[str] = []
    drops = scenario["drops"]
    vehicles: dict = {}
    for v in scenario["vehicles"]:
        for key in (v.get("plate"), v.get("vehicle_id")):
            if key is not None:
                vehicles[key] = v
    service_s = int(scenario["service_time_min"]) * 60
    depot_open_s = int(scenario["depot"]["window_start_min"]) * 60
    depot_close_s = int(scenario["depot"]["window_end_min"]) * 60

    seen: list[int] = []
    for route in plan.get("vehicles", []):
        key = route.get("plate", route.get("vehicle_id"))
        veh = vehicles.get(key)
        if veh is None:
            violations.append(f"unknown vehicle {key}")
            continue
        stops = route.get("stops", [])
        load_kg = 0
        load_m3 = 0
        for stop in stops:
            idx = stop.get("drop_index")
            if not isinstance(idx, int) or not (1 <= idx <= len(drops)):
                violations.append(f"{key}: invalid drop_index {idx!r}")
                continue
            seen.append(idx)
            load_kg += drops[idx - 1]["demand_kg"]
            load_m3 += drops[idx - 1]["demand_m3"]
        if load_kg > veh["capacity_kg"]:
            violations.append(
                f"{key}: load {load_kg} kg > capacity {veh['capacity_kg']} kg"
            )
        if load_m3 > veh["capacity_m3"]:
            violations.append(
                f"{key}: load {load_m3} m3 > capacity {veh['capacity_m3']} m3"
            )
        for field, recomputed in (("load_kg", load_kg), ("load_m3", load_m3)):
            reported_load = route.get(field)
            if reported_load is not None and reported_load != recomputed:
                violations.append(
                    f"{key}: reported {field} {reported_load} "
                    f"!= recomputed {recomputed}"
                )

        depart_s = route.get("departure_s")
        if not isinstance(depart_s, int):
            violations.append(f"{key}: missing/invalid departure_s")
            continue
        if depart_s < depot_open_s or depart_s > depot_close_s:
            violations.append(
                f"{key}: departure {depart_s}s outside depot window "
                f"[{depot_open_s}, {depot_close_s}]"
            )
        cur_s = depart_s
        cur_node = 0
        route_dist_m = 0
        for stop in stops:
            idx = stop.get("drop_index")
            if not isinstance(idx, int) or not (1 <= idx <= len(drops)):
                continue
            leg_m = dist_m[cur_node][idx]
            leg_s = time_s[cur_node][idx]
            route_dist_m += leg_m
            raw_arrival_s = cur_s + leg_s
            drop = drops[idx - 1]
            win_start_s = int(drop["window_start_min"]) * 60
            win_end_s = int(drop["window_end_min"]) * 60
            service_start_s = max(raw_arrival_s, win_start_s)
            if service_start_s > win_end_s:
                label = drop.get("label_fr", drop.get("drop_point_id", idx))
                violations.append(
                    f"{key}: drop {label} service start "
                    f"{service_start_s}s after window end {win_end_s}s"
                )
            reported = stop.get("arrival_s")
            if reported != service_start_s:
                label = drop.get("label_fr", drop.get("drop_point_id", idx))
                violations.append(
                    f"{key}: drop {label} reported arrival_s "
                    f"{reported} != recomputed {service_start_s}"
                )
            cur_s = service_start_s + service_s
            cur_node = idx
        route_dist_m += dist_m[cur_node][0]
        return_s = cur_s + time_s[cur_node][0]
        if route_dist_m > veh["range_km"] * 1000:
            violations.append(
                f"{key}: route {route_dist_m} m > range {veh['range_km']} km"
            )
        if return_s > depot_close_s:
            violations.append(
                f"{key}: return {return_s}s after depot close {depot_close_s}s"
            )
        reported_route_m = route.get("route_distance_m")
        if reported_route_m is not None and reported_route_m != route_dist_m:
            violations.append(
                f"{key}: reported route_distance_m {reported_route_m} "
                f"!= recomputed {route_dist_m}"
            )

    expected = set(range(1, len(drops) + 1))
    seen_set = set(seen)
    if len(seen) != len(seen_set):
        violations.append(f"duplicate drops served: {sorted(seen)}")
    missing = sorted(expected - seen_set)
    extra = sorted(seen_set - expected)
    if missing:
        violations.append(f"drops never served: {missing}")
    if extra:
        violations.append(f"unknown drops served: {extra}")
    return violations
