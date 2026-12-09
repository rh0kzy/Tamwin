"""Hardening tests (repo-hardening audit B5/B6): body-size limit, field
size caps, planner input caps, and docs/OpenAPI off by default.

Run from the repo root:
    pip install -r server/requirements.txt -r server/requirements-dev.txt
    python3 -m pytest server/tests/test_hardening.py -q
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import MAX_BODY_BYTES, create_app  # noqa: E402


def make_ulid(n: int) -> str:
    return f"{n:026d}"


def stock_event(n: int, **over) -> dict:
    event = {
        "id": make_ulid(n),
        "origin_device_id": "device-a",
        "updated_at": "2026-12-09T08:00:00Z",
        "kind": "stock",
        "depot_id": "depot-blida",
        "item_id": "item-01",
        "type": "receipt",
        "qty_signed": 10,
        "ref_doc": f"RCPT-{n:04d}",
        "actor": "clerk-sample",
        "occurred_at": "2026-12-09T08:00:00Z",
        "recorded_at": "2026-12-09T08:00:00Z",
        "note": "sample",
    }
    event.update(over)
    return event


def field_edit(n: int, **over) -> dict:
    event = {
        "id": make_ulid(n),
        "origin_device_id": "device-a",
        "updated_at": "2026-12-09T08:00:00Z",
        "kind": "field_edit",
        "item_id": "item-01",
        "field": "min_stock",
        "new_value": 20,
        "ref_doc": f"EDT-{n:04d}",
        "actor": "clerk-sample",
        "occurred_at": "2026-12-09T08:00:00Z",
        "recorded_at": "2026-12-09T08:00:00Z",
        "note": "sample",
    }
    event.update(over)
    return event


@pytest.fixture()
def client(tmp_path):
    with TestClient(create_app(tmp_path / "hub.db")) as c:
        yield c


# ------------------------------------------------------------------- B6

def test_docs_and_openapi_disabled_by_default(client):
    assert client.get("/docs").status_code == 404
    assert client.get("/redoc").status_code == 404
    assert client.get("/openapi.json").status_code == 404


def test_docs_enabled_only_when_opted_in(tmp_path):
    with TestClient(create_app(tmp_path / "hub.db", enable_docs=True)) as c:
        assert c.get("/docs").status_code == 200
        assert c.get("/openapi.json").status_code == 200


# ------------------------------------------------------------------- B5

def test_oversized_plan_body_rejected_413(client):
    body = b"x" * (MAX_BODY_BYTES + 1)
    res = client.post(
        "/plan", content=body, headers={"Content-Type": "application/json"}
    )
    assert res.status_code == 413
    assert res.json()["error"] == "ERR_BODY_TOO_LARGE"


def test_oversized_push_body_rejected_413(client):
    body = b"x" * (MAX_BODY_BYTES + 1)
    res = client.post(
        "/sync/push", content=body, headers={"Content-Type": "application/json"}
    )
    assert res.status_code == 413
    assert res.json()["error"] == "ERR_BODY_TOO_LARGE"


def test_oversized_note_field_rejected_422(client):
    resp = client.post(
        "/sync/push", json={"events": [stock_event(1, note="x" * 2000)]}
    )
    assert resp.status_code == 422
    assert client.get("/sync/pull").json()["events"] == []


def test_oversized_new_value_rejected_422(client):
    resp = client.post(
        "/sync/push", json={"events": [field_edit(1, new_value="x" * 2000)]}
    )
    assert resp.status_code == 422


def test_oversized_matrix_rejected_422_input(client):
    n = 257
    zeros = [[0] * n for _ in range(n)]
    payload = {
        "matrix": {"distance_m": zeros, "time_s": zeros},
        "scenario": {
            "seed": 42,
            "depot": {"window_start_min": 360, "window_end_min": 1200},
            "drops": [
                {
                    "demand_kg": 1,
                    "demand_m3": 1,
                    "window_start_min": 360,
                    "window_end_min": 1200,
                }
                for _ in range(n - 1)
            ],
            "vehicles": [
                {"plate": "T-01", "capacity_kg": 1000, "capacity_m3": 10, "range_km": 50}
            ],
        },
    }
    res = client.post("/plan", json=payload)
    assert res.status_code == 422
    assert res.json()["error"] == "ERR_PLAN_INPUT"


def test_nonfinite_matrix_value_rejected(client):
    payload = {
        "matrix": {
            "distance_m": [[0, float("inf")], [float("inf"), 0]],
            "time_s": [[0, 1], [1, 0]],
        },
        "scenario": {
            "seed": 42,
            "depot": {"window_start_min": 360, "window_end_min": 1200},
            "drops": [
                {
                    "demand_kg": 1,
                    "demand_m3": 1,
                    "window_start_min": 360,
                    "window_end_min": 1200,
                }
            ],
            "vehicles": [
                {"plate": "T-01", "capacity_kg": 1000, "capacity_m3": 10, "range_km": 50}
            ],
        },
    }
    res = client.post(
        "/plan",
        content=json.dumps(payload),
        headers={"Content-Type": "application/json"},
    )
    assert res.status_code == 422
