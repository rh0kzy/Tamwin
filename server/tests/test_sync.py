"""Hub tests: push idempotence, pull cursor paging, conflict flagging,
malformed-batch atomicity. Run from the repo root:

    pip install -r server/requirements.txt -r server/requirements-dev.txt
    python3 -m pytest server/tests -q
"""

from __future__ import annotations

import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import create_app  # noqa: E402
from store import SyncStore  # noqa: E402

BASE = datetime(2026, 12, 9, 8, 0, tzinfo=timezone.utc)


def make_ulid(n: int) -> str:
    """Deterministic ULID-shaped id (26 Crockford digits, sortable by n)."""
    return f"{n:026d}"


def iso(minutes: int = 0) -> str:
    return (BASE + timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%SZ")


def stock_event(n: int, *, qty: int = 10, occurred_minute: int | None = None, **over) -> dict:
    minute = n if occurred_minute is None else occurred_minute
    event = {
        "id": make_ulid(n),
        "origin_device_id": "device-a",
        "updated_at": iso(minute),
        "kind": "stock",
        "depot_id": "depot-blida",
        "dest_depot_id": None,
        "item_id": "item-01",
        "type": "receipt",
        "qty_signed": qty,
        "field": None,
        "new_value": None,
        "supersedes_event_id": None,
        "ref_doc": f"RCPT-{n:04d}",
        "actor": "clerk-sample",
        "occurred_at": iso(minute),
        "recorded_at": iso(minute),
        "note": "sample",
    }
    event.update(over)
    return event


def field_edit(n: int, *, entity: str = "item-01", field: str = "min_stock",
               value=20, supersedes: str | None = None, origin: str = "device-a",
               supersedes_many: list[str] | None = None, **over) -> dict:
    event = {
        "id": make_ulid(n),
        "origin_device_id": origin,
        "updated_at": iso(n),
        "kind": "field_edit",
        "depot_id": None,
        "dest_depot_id": None,
        "item_id": entity,
        "type": None,
        "qty_signed": None,
        "field": field,
        "new_value": value,
        "supersedes_event_id": supersedes,
        "ref_doc": f"EDT-{n:04d}",
        "actor": "clerk-sample",
        "occurred_at": iso(n),
        "recorded_at": iso(n),
        "note": "master-data edit (sample)",
    }
    if supersedes_many is not None:
        event["supersedes_event_ids"] = supersedes_many
    event.update(over)
    return event


@pytest.fixture()
def client(tmp_path):
    app = create_app(tmp_path / "hub.db")
    with TestClient(app) as c:
        yield c


def pull_all(client) -> list[dict]:
    events: list[dict] = []
    cursor = "0"
    while True:
        resp = client.get("/sync/pull", params={"since": cursor, "limit": 100})
        assert resp.status_code == 200
        body = resp.json()
        events.extend(body["events"])
        cursor = body["next_cursor"]
        if not body["has_more"]:
            return events


# ---------------------------------------------------------------- health

def test_health_shape_unchanged(client):
    resp = client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "service": "tamwin-hub-stub"}


# ------------------------------------------------------------------- push

def test_push_accepts_and_pull_returns_events(client):
    batch = [stock_event(1), stock_event(2, qty=-3, type="issue")]
    resp = client.post("/sync/push", json={"events": batch})
    assert resp.status_code == 200
    body = resp.json()
    assert body["accepted"] == 2
    assert body["duplicates"] == 0
    assert body["accepted_ids"] == [make_ulid(1), make_ulid(2)]
    assert body["conflicts"] == []

    pulled = pull_all(client)
    assert [e["id"] for e in pulled] == [make_ulid(1), make_ulid(2)]
    first = pulled[0]
    assert first["kind"] == "stock"
    assert first["qty_signed"] == 10
    assert first["depot_id"] == "depot-blida"
    assert first["seq"] == 1


def test_push_is_idempotent(client):
    batch = [stock_event(1), stock_event(2)]
    assert client.post("/sync/push", json={"events": batch}).json()["accepted"] == 2
    again = client.post("/sync/push", json={"events": batch}).json()
    assert again["accepted"] == 0
    assert again["duplicates"] == 2
    assert again["duplicate_ids"] == [make_ulid(1), make_ulid(2)]
    assert len(pull_all(client)) == 2


def test_duplicate_within_one_batch_counts_once(client):
    event = stock_event(1)
    body = client.post("/sync/push", json={"events": [event, event]}).json()
    assert body["accepted"] == 1
    assert body["duplicates"] == 1
    assert len(pull_all(client)) == 1


def test_empty_batch_is_a_noop(client):
    body = client.post("/sync/push", json={"events": []}).json()
    assert body == {
        "accepted": 0, "duplicates": 0,
        "accepted_ids": [], "duplicate_ids": [], "conflicts": [],
    }


# ------------------------------------------------------------------- pull

def test_pull_cursor_paging_walks_everything_once(client):
    for n in range(1, 6):
        client.post("/sync/push", json={"events": [stock_event(n)]})

    seen: list[str] = []
    cursor = 0
    pages = 0
    while True:
        body = client.get(
            "/sync/pull", params={"since": cursor, "limit": 2}
        ).json()
        pages += 1
        seen.extend(e["id"] for e in body["events"])
        cursor = int(body["next_cursor"])
        if not body["has_more"]:
            break
    assert pages == 3
    assert seen == [make_ulid(n) for n in range(1, 6)]

    tail = client.get("/sync/pull", params={"since": cursor}).json()
    assert tail["events"] == []
    assert tail["next_cursor"] == str(cursor)
    assert tail["has_more"] is False


def test_pull_order_is_arrival_seq_not_occurred_at(client):
    # Pushed newest-occurred first: pull must return arrival order (seq),
    # so a late-arriving older event is never stranded behind a cursor.
    client.post("/sync/push", json={"events": [
        stock_event(1, occurred_minute=50),
        stock_event(2, occurred_minute=5),
    ]})
    pulled = pull_all(client)
    assert [e["id"] for e in pulled] == [make_ulid(1), make_ulid(2)]
    assert [e["seq"] for e in pulled] == [1, 2]


def test_pull_rejects_bad_cursor(client):
    assert client.get("/sync/pull", params={"since": -1}).status_code == 422
    assert client.get("/sync/pull", params={"since": "soon"}).status_code == 422
    assert client.get("/sync/pull", params={"limit": 0}).status_code == 422


# --------------------------------------------------------------- conflicts

def push_fork(client) -> dict:
    genesis = field_edit(1, value=10)
    fork_a = field_edit(2, value=20, supersedes=make_ulid(1), origin="device-a")
    fork_b = field_edit(3, value=60, supersedes=make_ulid(1), origin="device-b")
    client.post("/sync/push", json={"events": [genesis]})
    return client.post("/sync/push", json={"events": [fork_a, fork_b]}).json()


def test_fork_with_differing_values_is_flagged(client):
    body = push_fork(client)
    assert body["accepted"] == 2
    assert len(body["conflicts"]) == 1
    conflict = body["conflicts"][0]
    # FNV-1a fingerprint shared with the TS lib (same fixture there).
    assert conflict["conflict_id"] == "conflict-4b3a1bd677b7e0c0"
    assert conflict["entity_id"] == "item-01"
    assert conflict["field"] == "min_stock"
    assert conflict["status"] == "needs_review"
    assert conflict["fork_parent_ids"] == [make_ulid(1)]
    branches = {b["event_id"]: b for b in conflict["branches"]}
    assert branches[make_ulid(2)]["new_value"] == 20
    assert branches[make_ulid(3)]["new_value"] == 60
    assert branches[make_ulid(3)]["origin_device_id"] == "device-b"

    listed = client.get("/sync/conflicts").json()
    assert listed["count"] == 1
    assert listed["conflicts"] == body["conflicts"]


def test_sequential_chain_is_not_a_conflict(client):
    client.post("/sync/push", json={"events": [
        field_edit(1, value=10),
        field_edit(2, value=20, supersedes=make_ulid(1)),
        field_edit(3, value=21, supersedes=make_ulid(2)),
    ]})
    listed = client.get("/sync/conflicts").json()
    assert listed["count"] == 0
    assert listed["same_value_forks"] == 0


def test_same_value_fork_converges_without_conflict(client):
    client.post("/sync/push", json={"events": [
        field_edit(1, value=10),
        field_edit(2, value=42, supersedes=make_ulid(1), origin="device-a"),
        field_edit(3, value=42, supersedes=make_ulid(1), origin="device-b"),
    ]})
    listed = client.get("/sync/conflicts").json()
    assert listed["count"] == 0
    assert listed["same_value_forks"] == 1


def test_resolution_edit_superseding_all_heads_clears_conflict(client):
    push_fork(client)
    resolution = field_edit(
        4, value=20, supersedes=make_ulid(2), origin="device-a",
        supersedes_many=[make_ulid(2), make_ulid(3)],
    )
    body = client.post("/sync/push", json={"events": [resolution]}).json()
    assert body["conflicts"] == []
    assert client.get("/sync/conflicts").json()["count"] == 0


# ------------------------------------------------------------- malformed

BAD_BATCHES = [
    ("unknown type enum", stock_event(9, type="steal")),
    ("qty as string", stock_event(9, qty_signed="5")),
    ("qty as bool", stock_event(9, qty_signed=True)),
    ("bad ulid", stock_event(9, id="not-a-ulid")),
    ("garbage timestamp", stock_event(9, occurred_at="yesterday")),
    ("stock missing qty", {k: v for k, v in stock_event(9).items() if k != "qty_signed"}),
    ("stock carrying field edit data", stock_event(9, field="min_stock")),
    ("field_edit carrying qty", field_edit(9, qty_signed=3)),
    ("field_edit without value", {k: v for k, v in field_edit(9).items() if k != "new_value"}),
]


@pytest.mark.parametrize("label,bad", BAD_BATCHES, ids=[b[0] for b in BAD_BATCHES])
def test_malformed_batch_rejected_with_no_partial_write(client, label, bad):
    resp = client.post("/sync/push", json={"events": [stock_event(1), bad]})
    assert resp.status_code == 422, label
    assert pull_all(client) == []


def test_non_list_events_rejected(client):
    assert client.post("/sync/push", json={"events": {"id": "x"}}).status_code == 422
    assert pull_all(client) == []


# ------------------------------------------------------------- append-only

def test_store_rejects_update_and_delete(tmp_path):
    store = SyncStore(tmp_path / "hub.db")
    store.insert_batch([stock_event(1)])
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        store._conn.execute("UPDATE events SET note = 'tamper'")
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        store._conn.execute("DELETE FROM events")
    store._conn.rollback()
    assert len(store.all_events()) == 1
    store.close()


def test_no_mutation_endpoints(client):
    for method in ("PUT", "PATCH", "DELETE"):
        assert client.request(method, "/sync/push").status_code == 405
        assert client.request(method, "/sync/conflicts").status_code == 405
