"""SQLite storage + conflict detection for the Tamwin sync hub.

Storage is append-only (triggers reject UPDATE/DELETE, as in the week-1
spike) and keyed by event ULID. The hub assigns a monotonically increasing
``seq`` on insert; ``GET /sync/pull`` pages by ``seq`` so events that arrive
late with an older ``occurred_at`` are never skipped by a cursor.

Conflict rule (same semantics as ``detect_conflicts`` in
``spikes/week1-sync/run.py``): field edits form a per-(entity, field) chain
via ``supersedes_event_id``. Heads are edits nobody superseded. More than
one head with differing values is a fork -> one ``needs_review`` conflict.
More than one head with the same value converges harmlessly (no conflict).
No winner is ever picked here.

One deliberate deviation from the spike: the conflict fingerprint. The spike
uses the first 16 hex chars of a SHA-256 over entity/field/head ids. The hub
and the browser TS sync lib (``apps/web/src/lib/sync/``) share an FNV-1a
64-bit fingerprint instead, so both compute byte-identical conflict ids with
synchronous code that also runs in a browser (no async SubtleCrypto). The
fork rule, record shape and ``needs_review`` status are unchanged.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path

EVENT_TYPES = ("receipt", "issue", "adjust", "transfer", "expire")

# Columns persisted per event (wire envelope plus the hub-assigned seq).
# ``supersedes_event_ids`` is a JSON array text: a resolution edit must
# supersede *every* fork head to clear a conflict, which the single
# spike-style ``supersedes_event_id`` cannot express.
DB_COLUMNS = [
    "id", "origin_device_id", "updated_at", "kind",
    "depot_id", "dest_depot_id", "item_id", "type", "qty_signed",
    "field", "new_value", "supersedes_event_id", "supersedes_event_ids",
    "ref_doc", "actor", "occurred_at", "recorded_at", "note",
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS events (
    seq                     INTEGER PRIMARY KEY AUTOINCREMENT,
    id                      TEXT NOT NULL UNIQUE,
    origin_device_id        TEXT NOT NULL,
    updated_at              TEXT NOT NULL,
    kind                    TEXT NOT NULL CHECK (kind IN ('stock','field_edit')),
    depot_id                TEXT,
    dest_depot_id           TEXT,
    item_id                 TEXT NOT NULL,
    type                    TEXT CHECK (type IS NULL OR type IN
                              ('receipt','issue','adjust','transfer','expire')),
    qty_signed              INTEGER,
    field                   TEXT,
    new_value               TEXT,
    supersedes_event_id     TEXT,
    supersedes_event_ids    TEXT,
    ref_doc                 TEXT NOT NULL DEFAULT '',
    actor                   TEXT NOT NULL DEFAULT '',
    occurred_at             TEXT NOT NULL,
    recorded_at             TEXT NOT NULL,
    note                    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_events_order ON events (occurred_at, id);
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'append-only ledger: UPDATE forbidden'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'append-only ledger: DELETE forbidden'); END;
"""


def fnv1a64_hex(text: str) -> str:
    """FNV-1a 64-bit over the UTF-8 bytes of ``text``, 16 lowercase hex chars."""
    h = 0xCBF29CE484222325
    for byte in text.encode("utf-8"):
        h ^= byte
        h = (h * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return f"{h:016x}"


def _canonical(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def detect_conflicts(rows: list[dict]) -> tuple[list[dict], int]:
    """Port of the spike rule over hub rows (``new_value`` already parsed).

    Returns ``(conflicts, same_value_fork_count)``. Conflicts are sorted by
    (entity_id, field); each conflict carries its head branches sorted by
    event id and status ``needs_review``.
    """
    edits = [r for r in rows if r.get("kind") == "field_edit"]
    groups: dict[tuple[str, str], list[dict]] = {}
    for e in edits:
        groups.setdefault((e["item_id"], e["field"]), []).append(e)

    conflicts: list[dict] = []
    same_value_forks = 0
    for (entity, field), group in sorted(groups.items()):
        superseded: set[str] = set()
        for e in group:
            if e.get("supersedes_event_id"):
                superseded.add(e["supersedes_event_id"])
            for parent in e.get("supersedes_event_ids") or []:
                superseded.add(parent)
        heads = [e for e in group if e["id"] not in superseded]
        if len(heads) <= 1:
            continue
        if len({_canonical(h.get("new_value")) for h in heads}) == 1:
            same_value_forks += 1
            continue
        heads_sorted = sorted(heads, key=lambda h: h["id"])
        head_ids = [h["id"] for h in heads_sorted]
        fingerprint = fnv1a64_hex(f"{entity}\x00{field}\x00{','.join(head_ids)}")
        fork_parents = sorted({
            *{h.get("supersedes_event_id") or "" for h in heads_sorted},
            *[p for h in heads_sorted for p in (h.get("supersedes_event_ids") or [])],
        })
        conflicts.append({
            "conflict_id": f"conflict-{fingerprint}",
            "entity_id": entity,
            "field": field,
            "fork_parent_ids": fork_parents,
            "branches": [{
                "event_id": h["id"],
                "origin_device_id": h["origin_device_id"],
                "new_value": h.get("new_value"),
                "updated_at": h["updated_at"],
            } for h in heads_sorted],
            "status": "needs_review",
        })
    return conflicts, same_value_forks


def _row_params(event: dict) -> list:
    values = []
    for col in DB_COLUMNS:
        value = event.get(col)
        if col == "new_value":
            value = _canonical(event.get("new_value")) if event.get("kind") == "field_edit" else None
        elif col == "supersedes_event_ids":
            value = json.dumps(event["supersedes_event_ids"]) if event.get("supersedes_event_ids") else None
        values.append(value)
    return values


def _row_to_envelope(row: sqlite3.Row) -> dict:
    out = {col: row[col] for col in DB_COLUMNS}
    out["new_value"] = (
        json.loads(row["new_value"])
        if row["kind"] == "field_edit" and row["new_value"] is not None
        else None
    )
    out["supersedes_event_ids"] = (
        json.loads(row["supersedes_event_ids"]) if row["supersedes_event_ids"] else None
    )
    out["seq"] = row["seq"]
    return out


class SyncStore:
    """One-process SQLite store. A lock serialises access (prototype hub:
    a single uvicorn process; see server/README honest limits)."""

    def __init__(self, path: str | Path):
        self.path = str(path)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.executescript(SCHEMA)
            self._conn.commit()

    def insert_batch(self, events: list[dict]) -> tuple[list[str], list[str]]:
        """Insert a whole batch in one transaction (INSERT OR IGNORE by id).

        Returns (accepted_ids, duplicate_ids), each in batch order.
        Validation happens before this is called, so a malformed batch
        never reaches storage (no partial writes).
        """
        accepted: list[str] = []
        duplicates: list[str] = []
        sql = (
            f"INSERT OR IGNORE INTO events ({','.join(DB_COLUMNS)}) "
            f"VALUES ({','.join('?' * len(DB_COLUMNS))})"
        )
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                for event in events:
                    cur = self._conn.execute(sql, _row_params(event))
                    if cur.rowcount == 1:
                        accepted.append(event["id"])
                    else:
                        duplicates.append(event["id"])
                self._conn.execute("COMMIT")
            except Exception:
                self._conn.execute("ROLLBACK")
                raise
        return accepted, duplicates

    def rows_since(self, since: int, limit: int) -> tuple[list[dict], bool]:
        """Events with seq > since, arrival order, plus has_more flag."""
        cols = ",".join(["seq", *DB_COLUMNS])
        with self._lock:
            rows = self._conn.execute(
                f"SELECT {cols} FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?",
                (since, limit + 1),
            ).fetchall()
        has_more = len(rows) > limit
        return [_row_to_envelope(r) for r in rows[:limit]], has_more

    def all_events(self) -> list[dict]:
        cols = ",".join(["seq", *DB_COLUMNS])
        with self._lock:
            rows = self._conn.execute(
                f"SELECT {cols} FROM events ORDER BY seq ASC"
            ).fetchall()
        return [_row_to_envelope(r) for r in rows]

    def conflicts(self) -> tuple[list[dict], int]:
        return detect_conflicts(self.all_events())

    def close(self) -> None:
        with self._lock:
            self._conn.close()
