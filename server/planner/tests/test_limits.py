"""Planner input-limit tests (repo-hardening audit B5).

Run from the repo root:
    python3 -m unittest discover -s server/planner/tests -v
"""
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "server"))

from planner import plan_routes  # noqa: E402
from planner.planner import MAX_NODES, MAX_VEHICLES  # noqa: E402


def synthetic(n_drops=1, n_vehicles=1):
    matrix = {
        "distance_m": [[0 if i == j else 1000 for j in range(n_drops + 1)]
                       for i in range(n_drops + 1)],
        "time_s": [[0 if i == j else 600 for j in range(n_drops + 1)]
                   for i in range(n_drops + 1)],
    }
    scenario = {
        "seed": 42,
        "depot": {"window_start_min": 360, "window_end_min": 1200},
        "drops": [
            {"demand_kg": 1, "demand_m3": 1,
             "window_start_min": 360, "window_end_min": 1200}
            for _ in range(n_drops)
        ],
        "vehicles": [
            {"plate": f"T-{i + 1:02d}", "capacity_kg": 1000,
             "capacity_m3": 10, "range_km": 50}
            for i in range(n_vehicles)
        ],
    }
    return matrix, scenario


class TestPlannerLimits(unittest.TestCase):
    def test_matrix_over_node_cap_rejected(self):
        matrix, scenario = synthetic(n_drops=MAX_NODES)
        with self.assertRaisesRegex(ValueError, str(MAX_NODES)):
            plan_routes(matrix, scenario, time_limit_s=1)

    def test_nonfinite_matrix_entry_rejected(self):
        matrix, scenario = synthetic()
        matrix["distance_m"][0][1] = float("inf")
        with self.assertRaisesRegex(ValueError, "finite"):
            plan_routes(matrix, scenario, time_limit_s=1)

    def test_nonfinite_demand_rejected(self):
        matrix, scenario = synthetic()
        scenario["drops"][0]["demand_kg"] = float("nan")
        with self.assertRaisesRegex(ValueError, "finite"):
            plan_routes(matrix, scenario, time_limit_s=1)

    def test_too_many_vehicles_rejected(self):
        matrix, scenario = synthetic(n_vehicles=MAX_VEHICLES + 1)
        with self.assertRaisesRegex(ValueError, str(MAX_VEHICLES)):
            plan_routes(matrix, scenario, time_limit_s=1)


if __name__ == "__main__":
    unittest.main()
