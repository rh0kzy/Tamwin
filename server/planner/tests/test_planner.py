"""Planner-core tests: committed spike matrix + scenario (no OSM extract,
no network). OR-Tools required (see ../requirements.txt).

Run from the repo root, e.g.:
  python3 -m unittest discover -s server/planner/tests -v
"""
import copy
import json
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "server"))

from planner import plan_routes, verify_plan  # noqa: E402

SPIKE = REPO_ROOT / "spikes" / "week1-routing"


def load_spike():
    scenario = json.loads((SPIKE / "scenario.json").read_text(encoding="utf-8"))
    matrix = json.loads((SPIKE / "results" / "matrix.json").read_text(encoding="utf-8"))
    return matrix, scenario


def synthetic(n_drops=2, demand_kg=100, capacity_kg=1000):
    matrix = {
        "distance_m": [[0 if i == j else 1000 for j in range(n_drops + 1)]
                       for i in range(n_drops + 1)],
        "time_s": [[0 if i == j else 600 for j in range(n_drops + 1)]
                   for i in range(n_drops + 1)],
    }
    scenario = {
        "seed": 42,
        "depot": {"window_start_min": 360, "window_end_min": 1200},
        "service_time_min": 20,
        "drops": [
            {"label_fr": f"D{i + 1}", "demand_kg": demand_kg, "demand_m3": 1,
             "window_start_min": 360, "window_end_min": 1200}
            for i in range(n_drops)
        ],
        "vehicles": [
            {"plate": "T-01", "capacity_kg": capacity_kg,
             "capacity_m3": 10, "range_km": 50}
        ],
    }
    return matrix, scenario


class TestSpikeScenario(unittest.TestCase):
    def test_eight_of_eight_served_and_verified(self):
        matrix, scenario = load_spike()
        result = plan_routes(matrix, scenario, time_limit_s=10)
        self.assertEqual(result["status"], "FEASIBLE", result)
        self.assertEqual(result["requested"], 8)
        self.assertEqual(result["served"], 8)
        self.assertEqual(result["unserved"], [])
        self.assertEqual(result["violations"], [])
        # Independent re-verification of the returned plan.
        self.assertEqual(
            verify_plan(scenario, matrix["distance_m"], matrix["time_s"], result),
            [],
        )
        # Every stop carries a cumulative load after service.
        for veh in result["vehicles"]:
            for stop in veh["stops"]:
                self.assertIn("load_kg_after", stop)
                self.assertIn("load_m3_after", stop)

    def test_two_run_determinism(self):
        matrix, scenario = load_spike()
        first = plan_routes(matrix, scenario, time_limit_s=5)
        second = plan_routes(matrix, scenario, time_limit_s=5)
        self.assertEqual(first["status"], "FEASIBLE", first)
        self.assertEqual(first["vehicles"], second["vehicles"])

    def test_snap_distances_carried_through(self):
        matrix, scenario = load_spike()
        result = plan_routes(matrix, scenario, time_limit_s=5)
        self.assertEqual(result["snap_m"], matrix["snap_m"])


class TestInfeasibleAndEmpty(unittest.TestCase):
    def assert_unserved_violations(self, result, expected_unserved):
        # Contract: violations is non-empty exactly when INFEASIBLE, with
        # one entry per unserved drop naming the drop and the reason.
        self.assertEqual(result["unserved"], expected_unserved)
        self.assertEqual(len(result["violations"]), len(expected_unserved), result)
        for idx, violation in zip(expected_unserved, result["violations"]):
            self.assertIn(f"drop {idx}", violation)
            self.assertIn("unserved", violation)

    def test_infeasible_capacity_total(self):
        matrix, scenario = synthetic(n_drops=2, demand_kg=600, capacity_kg=1000)
        result = plan_routes(matrix, scenario, time_limit_s=1)
        self.assertEqual(result["status"], "INFEASIBLE")
        self.assertEqual(result["served"], 0)
        self.assertIn("capacity", result["reason"])
        self.assert_unserved_violations(result, [1, 2])
        self.assertTrue(all("capacity" in v for v in result["violations"]), result)

    def test_infeasible_single_drop_heavier_than_every_vehicle(self):
        matrix, scenario = synthetic(n_drops=1, demand_kg=5000, capacity_kg=1000)
        # Total-demand precheck also fires here (5000 > 1000 fleet total).
        result = plan_routes(matrix, scenario, time_limit_s=1)
        self.assertEqual(result["status"], "INFEASIBLE")
        self.assert_unserved_violations(result, [1])

    def test_solver_no_feasible_routing_populates_violations(self):
        matrix, scenario = synthetic(n_drops=1)
        # Unreachable window: earliest arrival (depot open + 10 h leg) is
        # past the drop window end, so the solver finds no routing while
        # totals fit the fleet (no capacity precheck fires).
        matrix["time_s"][0][1] = 36000
        matrix["time_s"][1][0] = 36000
        scenario["drops"][0]["window_end_min"] = 720
        result = plan_routes(matrix, scenario, time_limit_s=5)
        self.assertEqual(result["status"], "INFEASIBLE", result)
        self.assertNotEqual(result["solver_status"], "CAPACITY_PRECHECK")
        self.assert_unserved_violations(result, [1])
        self.assertTrue(
            all("no feasible routing" in v for v in result["violations"]), result
        )

    def test_empty_requests_are_feasible_with_zero_served(self):
        matrix, scenario = synthetic(n_drops=0)
        result = plan_routes(matrix, scenario, time_limit_s=1)
        self.assertEqual(result["status"], "FEASIBLE")
        self.assertEqual(result["served"], 0)
        self.assertEqual(result["requested"], 0)
        self.assertEqual(result["unserved"], [])
        self.assertEqual(result["violations"], [])
        self.assertEqual(result["vehicles"][0]["stops"], [])
        self.assertEqual(result["vehicles"][0]["route_distance_m"], 0)

    def test_no_vehicles_is_infeasible(self):
        matrix, scenario = synthetic(n_drops=1)
        scenario = {**scenario, "vehicles": []}
        result = plan_routes(matrix, scenario, time_limit_s=1)
        self.assertEqual(result["status"], "INFEASIBLE")
        self.assert_unserved_violations(result, [1])
        self.assertTrue(all("no vehicles" in v for v in result["violations"]), result)


class TestInputValidation(unittest.TestCase):
    def test_matrix_shape_mismatch_raises(self):
        matrix, scenario = synthetic(n_drops=2)
        bad = {"distance_m": [[0, 1], [1, 0]], "time_s": [[0, 1], [1, 0]]}
        with self.assertRaises(ValueError):
            plan_routes(bad, scenario, time_limit_s=1)

    def test_invalid_window_raises(self):
        matrix, scenario = synthetic(n_drops=1)
        scenario = copy.deepcopy(scenario)
        scenario["drops"][0]["window_end_min"] = scenario["drops"][0]["window_start_min"]
        with self.assertRaises(ValueError):
            plan_routes(matrix, scenario, time_limit_s=1)


class TestFractionalDemands(unittest.TestCase):
    def test_fractional_kg_m3_not_truncated(self):
        matrix, scenario = synthetic(n_drops=1, demand_kg=100.5, capacity_kg=1000)
        scenario["drops"][0]["demand_m3"] = 1.5
        result = plan_routes(matrix, scenario, time_limit_s=1)
        self.assertEqual(result["status"], "FEASIBLE", result)
        self.assertEqual(result["vehicles"][0]["load_kg"], 100.5)
        self.assertEqual(result["vehicles"][0]["load_m3"], 1.5)


if __name__ == "__main__":
    unittest.main()
