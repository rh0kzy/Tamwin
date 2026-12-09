"""POST /plan endpoint tests on the bundled spike matrix+scenario.

Run from the repo root (Python 3.11 + ortools, see requirements):
    python3.11 -m pytest server/tests/test_plan.py -q
"""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import create_app  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
MATRIX = json.loads((ROOT / "fixtures" / "planner-matrix.json").read_text(encoding="utf-8"))
SCENARIO = json.loads((ROOT / "fixtures" / "planner-scenario.json").read_text(encoding="utf-8"))


@pytest.fixture()
def client(tmp_path):
    return TestClient(create_app(tmp_path / "hub.db"))


def test_plan_feasible_on_spike_matrix(client):
    res = client.post("/plan", json={"matrix": MATRIX, "scenario": SCENARIO})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "FEASIBLE"
    assert body["served"] == 8
    assert body["requested"] == 8
    assert body["violations"] == []


def test_plan_contracts_shape(client):
    scenario = copy.deepcopy(SCENARIO)
    body = {
        "matrix": MATRIX,
        "seed": scenario["seed"],
        "depot": scenario["depot"],
        "vehicles": scenario["vehicles"],
        "stops": scenario["drops"],
        "service_time_min": scenario.get("service_time_min", 20),
        "solver_time_limit_s": 10,
    }
    res = client.post("/plan", json=body)
    assert res.status_code == 200, res.text
    assert res.json()["served"] == 8


def test_plan_infeasible_when_demand_exceeds_fleet(client):
    scenario = copy.deepcopy(SCENARIO)
    for drop in scenario["drops"]:
        drop["demand_kg"] = 99999
    res = client.post("/plan", json={"matrix": MATRIX, "scenario": scenario})
    assert res.status_code == 422
    body = res.json()
    assert body["error"] == "ERR_PLAN_INFEASIBLE"
    assert body["plan"]["status"] == "INFEASIBLE"
    assert body["unserved"]


def test_plan_malformed_matrix_is_422_input(client):
    res = client.post("/plan", json={"matrix": {}, "scenario": SCENARIO})
    assert res.status_code == 422
    assert res.json()["error"] == "ERR_PLAN_INPUT"


def test_plan_cors_localhost_dev_origin(client):
    res = client.options(
        "/plan",
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert res.status_code in (200, 204)
    assert res.headers.get("access-control-allow-origin") == "http://localhost:3000"
