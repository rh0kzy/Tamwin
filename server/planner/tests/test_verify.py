"""Unit tests for the independent verifier (no OSM / OR-Tools needed).

Ported from ``spikes/week1-routing/tests/test_verify.py`` (same cases,
same expectations) against ``server/planner/verify.py``, plus the
planner-module adaptations (float loads, vehicle_id keying, reported-load
checks).

Run with:  python3 -m unittest discover -s server/planner/tests -v
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from planner.verify import verify_plan  # noqa: E402

# Node indexing: 0 depot, 1..2 drops. Every leg = 1000 m / 600 s, so the
# good route depot->A->B->depot is 3000 m.
DIST = [[0, 1000, 1000], [1000, 0, 1000], [1000, 1000, 0]]
TIME = [[0, 600, 600], [600, 0, 600], [600, 600, 0]]
SCENARIO = {
    "depot": {"window_start_min": 360, "window_end_min": 1200},
    "service_time_min": 20,
    "drops": [
        {"label_fr": "A", "demand_kg": 100, "demand_m3": 2,
         "window_start_min": 360, "window_end_min": 1200},
        {"label_fr": "B", "demand_kg": 200, "demand_m3": 3,
         "window_start_min": 360, "window_end_min": 1200},
    ],
    "vehicles": [
        {"plate": "T-01", "capacity_kg": 1000, "capacity_m3": 10, "range_km": 50},
    ],
}


def good_plan() -> dict:
    # Depart 06:00 (21600 s); A at 06:10, service 20 min -> B at 06:40.
    return {
        "vehicles": [{
            "plate": "T-01",
            "departure_s": 21600,
            "route_distance_m": 3000,
            "return_s": 21600 + 600 + 1200 + 600 + 600,
            "stops": [
                {"drop_index": 1, "arrival_s": 22200},
                {"drop_index": 2, "arrival_s": 24000},
            ],
        }]
    }


class TestVerifyPlan(unittest.TestCase):
    def test_feasible_plan_passes(self):
        self.assertEqual(verify_plan(SCENARIO, DIST, TIME, good_plan()), [])

    def test_missing_drop_fails(self):
        plan = good_plan()
        plan["vehicles"][0]["stops"] = plan["vehicles"][0]["stops"][:1]
        plan["vehicles"][0]["route_distance_m"] = 2000
        violations = verify_plan(SCENARIO, DIST, TIME, plan)
        self.assertTrue(any("never served" in v for v in violations), violations)

    def test_duplicate_drop_fails(self):
        plan = good_plan()
        plan["vehicles"][0]["stops"].append({"drop_index": 2, "arrival_s": 99999})
        violations = verify_plan(SCENARIO, DIST, TIME, plan)
        self.assertTrue(any("duplicate" in v for v in violations), violations)

    def test_overload_kg_fails(self):
        scenario = {**SCENARIO, "vehicles": [
            {"plate": "T-01", "capacity_kg": 250, "capacity_m3": 10, "range_km": 50}]}
        violations = verify_plan(scenario, DIST, TIME, good_plan())
        self.assertTrue(any("kg" in v for v in violations), violations)

    def test_overload_m3_fails(self):
        scenario = {**SCENARIO, "vehicles": [
            {"plate": "T-01", "capacity_kg": 1000, "capacity_m3": 4, "range_km": 50}]}
        violations = verify_plan(scenario, DIST, TIME, good_plan())
        self.assertTrue(any("m3" in v for v in violations), violations)

    def test_late_window_fails(self):
        scenario = {**SCENARIO,
                    "drops": [SCENARIO["drops"][0],
                              {**SCENARIO["drops"][1], "window_end_min": 399}]}
        violations = verify_plan(scenario, DIST, TIME, good_plan())
        self.assertTrue(any("window end" in v for v in violations), violations)

    def test_over_range_fails(self):
        scenario = {**SCENARIO, "vehicles": [
            {"plate": "T-01", "capacity_kg": 1000, "capacity_m3": 10, "range_km": 2}]}
        violations = verify_plan(scenario, DIST, TIME, good_plan())
        self.assertTrue(any("range" in v for v in violations), violations)

    def test_wrong_reported_arrival_fails(self):
        plan = good_plan()
        plan["vehicles"][0]["stops"][1]["arrival_s"] += 60
        violations = verify_plan(SCENARIO, DIST, TIME, plan)
        self.assertTrue(any("recomputed" in v for v in violations), violations)

    def test_late_depot_return_fails(self):
        scenario = {**SCENARIO,
                    "depot": {"window_start_min": 360, "window_end_min": 410}}
        violations = verify_plan(scenario, DIST, TIME, good_plan())
        self.assertTrue(any("return" in v for v in violations), violations)

    def test_wrong_reported_load_fails(self):
        plan = good_plan()
        plan["vehicles"][0]["load_kg"] = 999
        violations = verify_plan(SCENARIO, DIST, TIME, plan)
        self.assertTrue(any("reported load_kg" in v for v in violations), violations)

    def test_vehicle_id_keying(self):
        scenario = {**SCENARIO, "vehicles": [
            {"vehicle_id": "veh-1", "capacity_kg": 1000,
             "capacity_m3": 10, "range_km": 50}]}
        plan = good_plan()
        plan["vehicles"][0] = {**plan["vehicles"][0], "vehicle_id": "veh-1"}
        del plan["vehicles"][0]["plate"]
        self.assertEqual(verify_plan(scenario, DIST, TIME, plan), [])


if __name__ == "__main__":
    unittest.main()
