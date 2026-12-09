#!/usr/bin/env python3
"""Tamwin week-1 sync spike harness (AC-5 gate).

Two independent offline partitions, each its own SQLite store (device A /
device B), edit an append-only ledger offline, then merge on "reconnect"
via anti-entropy exchange of events only. Derived stock is recomputed
locally by replay on each device and is never synced.

Honest scope: this is a faithful TWO-STORE SIMULATION (two SQLite files,
one process). It is NOT two browser profiles and NOT browser SQLite/WASM.
See README.md in this folder for what this does and does not prove.

Run (one command, from the repo/task root):
    python3 spikes/week1-sync/run.py
Exit code 0 = AC-5 PASS, 1 = FAIL.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import shutil
import sqlite3
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

# --------------------------------------------------------------------------
# Constants / small helpers
# --------------------------------------------------------------------------

CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
DEVICE_A = "device-a"
DEVICE_B = "device-b"
BOOTSTRAP_ORIGIN = "device-a"  # genesis import happens on A, then synced to B

DEPOTS = ["depot-blida", "depot-djelfa", "depot-laghouat"]  # sample fixtures only
ITEMS = [f"item-{i:02d}" for i in range(1, 21)]  # 20 sample items
BASE_TS_MS = int(datetime(2026, 12, 9, tzinfo=timezone.utc).timestamp() * 1000)

EVENT_COLUMNS = [
    "id", "origin_device_id", "updated_at", "kind",
    "depot_id", "dest_depot_id", "item_id", "type", "qty_signed",
    "field", "new_value", "supersedes_event_id",
    "ref_doc", "actor", "occurred_at", "recorded_at", "note",
]


def iso(ms: int) -> str:
    dt = datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{ms % 1000:03d}Z"


def ulid(ts_ms: int, rng: random.Random) -> str:
    """ULID: 48-bit ms timestamp + 80-bit randomness, Crockford base32."""

    def enc(value: int, length: int) -> str:
        out = []
        for _ in range(length):
            out.append(CROCKFORD[value & 31])
            value >>= 5
        return "".join(reversed(out))

    return enc(ts_ms, 10) + enc(rng.getrandbits(80), 16)


def canonical_hash(rows: list[dict]) -> str:
    """SHA-256 over a canonical JSON serialization of the event log.

    Rows are sorted by (occurred_at, id); keys sorted; fixed separators.
    This is the 'byte-identical convergence' measure: identical canonical
    event-log bytes <=> identical hash. It is NOT a claim that the two
    SQLite *files* are byte-identical (page layout may differ).
    """
    ordered = sorted(rows, key=lambda r: (r["occurred_at"], r["id"]))
    blob = json.dumps(ordered, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


# --------------------------------------------------------------------------
# Store (one partition = one SQLite file)
# --------------------------------------------------------------------------

SCHEMA = """
CREATE TABLE events (
    id                  TEXT PRIMARY KEY,
    origin_device_id    TEXT NOT NULL,
    updated_at          TEXT NOT NULL,
    kind                TEXT NOT NULL CHECK (kind IN ('stock','field_edit')),
    depot_id            TEXT,
    dest_depot_id       TEXT,
    item_id             TEXT NOT NULL,
    type                TEXT,
    qty_signed          INTEGER,
    field               TEXT,
    new_value           TEXT,
    supersedes_event_id TEXT,
    ref_doc             TEXT,
    actor               TEXT,
    occurred_at         TEXT NOT NULL,
    recorded_at         TEXT NOT NULL,
    note                TEXT
);
CREATE INDEX idx_events_order ON events (occurred_at, id);
-- Append-only enforcement at the store level: no UPDATE / DELETE, ever.
CREATE TRIGGER events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'append-only ledger: UPDATE forbidden'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'append-only ledger: DELETE forbidden'); END;

CREATE TABLE stock_levels (  -- DERIVED, local only, never synced
    depot_id TEXT NOT NULL, item_id TEXT NOT NULL,
    on_hand INTEGER NOT NULL, as_of_event_id TEXT,
    PRIMARY KEY (depot_id, item_id)
);
CREATE TABLE conflicts (  -- DERIVED review queue, regenerated after merge
    conflict_id TEXT PRIMARY KEY, entity_id TEXT NOT NULL, field TEXT NOT NULL,
    heads_json TEXT NOT NULL, status TEXT NOT NULL
);
"""


class Store:
    def __init__(self, path: Path):
        self.path = path
        self.conn = sqlite3.connect(str(path))
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript(SCHEMA)

    def append(self, row: dict) -> None:
        cols = EVENT_COLUMNS
        self.conn.execute(
            f"INSERT INTO events ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})",
            [row.get(c) for c in cols],
        )
        self.conn.commit()

    def append_ignore(self, row: dict) -> bool:
        """Insert if absent; return True if actually inserted."""
        before = self.conn.total_changes
        cols = EVENT_COLUMNS
        self.conn.execute(
            f"INSERT OR IGNORE INTO events ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})",
            [row.get(c) for c in cols],
        )
        self.conn.commit()
        return self.conn.total_changes > before

    def append_many_ignore(self, rows: list[dict]) -> int:
        """Insert a batch atomically (one transaction); return rows inserted."""
        before = self.conn.total_changes
        cols = EVENT_COLUMNS
        self.conn.executemany(
            f"INSERT OR IGNORE INTO events ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})",
            [[r.get(c) for c in cols] for r in rows],
        )
        self.conn.commit()
        return self.conn.total_changes - before

    def all_events(self) -> list[dict]:
        cur = self.conn.execute(f"SELECT {','.join(EVENT_COLUMNS)} FROM events")
        return [dict(r) for r in cur.fetchall()]

    def id_set(self) -> set[str]:
        return {r[0] for r in self.conn.execute("SELECT id FROM events")}

    def replay_stock(self) -> dict[tuple[str, str], int]:
        """Recompute derived StockLevel by replaying stock events in order."""
        rows = [r for r in self.all_events() if r["kind"] == "stock"]
        rows.sort(key=lambda r: (r["occurred_at"], r["id"]))
        levels: dict[tuple[str, str], int] = {(d, i): 0 for d in DEPOTS for i in ITEMS}
        as_of: dict[tuple[str, str], str] = {}
        for r in rows:
            if r["type"] == "transfer":
                levels[(r["depot_id"], r["item_id"])] += r["qty_signed"]  # negative
                levels[(r["dest_depot_id"], r["item_id"])] += -r["qty_signed"]  # positive
                as_of[(r["dest_depot_id"], r["item_id"])] = r["id"]
            else:
                levels[(r["depot_id"], r["item_id"])] += r["qty_signed"]
            as_of[(r["depot_id"], r["item_id"])] = r["id"]
        self.conn.execute("DELETE FROM stock_levels")
        self.conn.executemany(
            "INSERT INTO stock_levels (depot_id, item_id, on_hand, as_of_event_id) VALUES (?,?,?,?)",
            [(d, i, levels[(d, i)], as_of.get((d, i))) for d in DEPOTS for i in ITEMS],
        )
        self.conn.commit()
        return levels

    def stock_levels(self) -> dict[tuple[str, str], int]:
        return {(r["depot_id"], r["item_id"]): r["on_hand"]
                for r in self.conn.execute("SELECT * FROM stock_levels")}

    def close(self) -> None:
        self.conn.close()


def detect_conflicts(rows: list[dict]) -> tuple[list[dict], int]:
    """Same-field conflict detection, run identically on each device.

    Field edits form a per-(entity, field) chain via supersedes_event_id.
    Heads = edits nobody superseded. >1 head with differing values means
    the partitions forked: that is a conflict. No winner is picked; the
    record is queued for one-click human review (status=needs_review).
    >1 head with the SAME value converges harmlessly and is not a conflict.
    Returns (conflict_records, same_value_fork_count).
    """
    edits = [r for r in rows if r["kind"] == "field_edit"]
    groups: dict[tuple[str, str], list[dict]] = {}
    for e in edits:
        groups.setdefault((e["item_id"], e["field"]), []).append(e)

    conflicts: list[dict] = []
    same_value_forks = 0
    for (entity, field), group in sorted(groups.items()):
        superseded = {e["supersedes_event_id"] for e in group if e["supersedes_event_id"]}
        heads = [e for e in group if e["id"] not in superseded]
        if len(heads) <= 1:
            continue
        if len({h["new_value"] for h in heads}) == 1:
            same_value_forks += 1
            continue
        heads_sorted = sorted(heads, key=lambda h: h["id"])
        fingerprint = hashlib.sha256(json.dumps(
            {"entity": entity, "field": field,
             "heads": [h["id"] for h in heads_sorted]},
            sort_keys=True).encode()).hexdigest()[:16]
        conflicts.append({
            "conflict_id": f"conflict-{fingerprint}",
            "entity_id": entity,
            "field": field,
            "fork_parent_ids": sorted({h["supersedes_event_id"] or "" for h in heads_sorted}),
            "branches": [{
                "event_id": h["id"],
                "origin_device_id": h["origin_device_id"],
                "new_value": json.loads(h["new_value"]) if h["new_value"] is not None else None,
                "updated_at": h["updated_at"],
            } for h in heads_sorted],
            "status": "needs_review",
        })
    return conflicts, same_value_forks


def persist_conflicts(store: Store, conflicts: list[dict]) -> None:
    store.conn.execute("DELETE FROM conflicts")
    store.conn.executemany(
        "INSERT INTO conflicts (conflict_id, entity_id, field, heads_json, status) VALUES (?,?,?,?,?)",
        [(c["conflict_id"], c["entity_id"], c["field"],
          json.dumps(c["branches"], sort_keys=True), c["status"]) for c in conflicts],
    )
    store.conn.commit()


def anti_entropy_sync(src: Store, dst: Store, rng: random.Random, batch: int = 37) -> int:
    """Transfer only events dst is missing, in shuffled batches (arrival
    order must not matter). Returns number of events transferred."""
    missing = src.id_set() - dst.id_set()
    if not missing:
        return 0
    by_id = {r["id"]: r for r in src.all_events() if r["id"] in missing}
    order = sorted(missing)
    rng.shuffle(order)  # out-of-order arrival on purpose
    moved = 0
    for i in range(0, len(order), batch):
        moved += dst.append_many_ignore([by_id[eid] for eid in order[i:i + batch]])
    return moved


# --------------------------------------------------------------------------
# Partition simulator (offline editing on one device)
# --------------------------------------------------------------------------

class Partition:
    def __init__(self, device_id: str, store: Store, rng: random.Random, clock_ms: int, actor: str):
        self.device_id = device_id
        self.store = store
        self.rng = rng
        self.clock_ms = clock_ms
        self.actor = actor
        self.counter = 0
        self.local_stock: dict[tuple[str, str], int] = {}
        # (entity, field) -> head event id last seen by this device
        self.known_heads: dict[tuple[str, str], str] = {}

    def tick(self) -> int:
        self.clock_ms += self.rng.randint(5_000, 120_000)
        return self.clock_ms

    def init_heads_from_store(self) -> None:
        rows = self.store.all_events()
        edits = [r for r in rows if r["kind"] == "field_edit"]
        superseded = {e["supersedes_event_id"] for e in edits if e["supersedes_event_id"]}
        for e in edits:
            if e["id"] not in superseded:
                self.known_heads[(e["item_id"], e["field"])] = e["id"]

    def stock_op(self) -> dict:
        self.counter += 1
        ts = self.tick()
        recorded = ts + self.rng.randint(0, 2_000)
        kind_roll = self.rng.random()
        item = self.rng.choice(ITEMS)
        depot = self.rng.choice(DEPOTS)

        if kind_roll < 0.30:  # receipt
            qty = self.rng.randint(5, 40)
            row = self._stock(ts, recorded, item, depot, None, "receipt", qty,
                              f"RCPT-{self.counter:04d}", "goods receipt (sample)")
            self.local_stock[(depot, item)] += qty
        elif kind_roll < 0.65:  # issue (bounded by local view)
            qty = self.rng.randint(1, 15)
            cell = self._cell_with_stock(item, qty)
            if cell is None:
                qty = self.rng.randint(5, 40)
                row = self._stock(ts, recorded, item, depot, None, "receipt", qty,
                                  f"RCPT-{self.counter:04d}", "goods receipt (sample)")
                self.local_stock[(depot, item)] += qty
            else:
                d, it = cell
                row = self._stock(ts, recorded, it, d, None, "issue", -qty,
                                  f"ISS-{self.counter:04d}", "issue (sample)")
                self.local_stock[(d, it)] -= qty
        elif kind_roll < 0.85:  # transfer (bounded by local view)
            qty = self.rng.randint(1, 20)
            cell = self._cell_with_stock(item, qty)
            if cell is None:
                qty = self.rng.randint(5, 40)
                row = self._stock(ts, recorded, item, depot, None, "receipt", qty,
                                  f"RCPT-{self.counter:04d}", "goods receipt (sample)")
                self.local_stock[(depot, item)] += qty
            else:
                src, it = cell
                dst = self.rng.choice([d for d in DEPOTS if d != src])
                row = self._stock(ts, recorded, it, src, dst, "transfer", -qty,
                                  f"TRF-{self.counter:04d}", "transfer (sample)")
                self.local_stock[(src, it)] -= qty
                self.local_stock[(dst, it)] += qty
        else:  # adjust (cycle count; never below zero in local view)
            delta = self.rng.choice([d for d in range(-5, 6) if d != 0])
            cur = self.local_stock[(depot, item)]
            if cur + delta < 0:
                delta = abs(delta)
            row = self._stock(ts, recorded, item, depot, None, "adjust", delta,
                              f"ADJ-{self.counter:04d}", "cycle-count adjust (sample)")
            self.local_stock[(depot, item)] += delta
        self.store.append(row)
        return row

    def _cell_with_stock(self, item: str, need: int):
        candidates = [(d, item) for d in DEPOTS if self.local_stock[(d, item)] >= need]
        return self.rng.choice(candidates) if candidates else None

    def _stock(self, ts, recorded, item, depot, dest, typ, qty, ref, note) -> dict:
        return {
            "id": ulid(ts, self.rng), "origin_device_id": self.device_id,
            "updated_at": iso(recorded), "kind": "stock",
            "depot_id": depot, "dest_depot_id": dest, "item_id": item,
            "type": typ, "qty_signed": qty, "field": None, "new_value": None,
            "supersedes_event_id": None, "ref_doc": ref, "actor": self.actor,
            "occurred_at": iso(ts), "recorded_at": iso(recorded), "note": note,
        }

    def field_edit(self, entity: str, field: str, value, note: str = "master-data edit (sample)") -> dict:
        self.counter += 1
        ts = self.tick()
        recorded = ts + self.rng.randint(0, 2_000)
        parent = self.known_heads.get((entity, field))
        row = {
            "id": ulid(ts, self.rng), "origin_device_id": self.device_id,
            "updated_at": iso(recorded), "kind": "field_edit",
            "depot_id": None, "dest_depot_id": None, "item_id": entity,
            "type": None, "qty_signed": None, "field": field,
            "new_value": json.dumps(value), "supersedes_event_id": parent,
            "ref_doc": f"EDT-{self.counter:04d}", "actor": self.actor,
            "occurred_at": iso(ts), "recorded_at": iso(recorded), "note": note,
        }
        self.store.append(row)
        self.known_heads[(entity, field)] = row["id"]
        return row


# --------------------------------------------------------------------------
# Harness
# --------------------------------------------------------------------------

def main() -> int:
    ap = argparse.ArgumentParser(description="Tamwin week-1 sync spike (AC-5)")
    ap.add_argument("--seed", type=int, default=20261209)
    ap.add_argument("--ops-per-device", type=int, default=310,
                    help="divergent stock operations per device (>=250 keeps total >=500)")
    ap.add_argument("--out", type=str, default=None, help="output dir (default: <script>/out)")
    args = ap.parse_args()

    script_dir = Path(__file__).resolve().parent
    out = Path(args.out).resolve() if args.out else script_dir / "out"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    rng_boot = random.Random(args.seed ^ 0xB007)
    rng_a = random.Random(args.seed + 1)
    rng_b = random.Random(args.seed + 2)
    rng_merge = random.Random(args.seed + 3)

    path_a, path_b = out / "device_a.db", out / "device_b.db"
    store_a, store_b = Store(path_a), Store(path_b)
    part_a = Partition(DEVICE_A, store_a, rng_a, BASE_TS_MS, "clerk-sample-a")
    part_b = Partition(DEVICE_B, store_b, rng_b, BASE_TS_MS, "clerk-sample-b")
    part_a.local_stock = {(d, i): 0 for d in DEPOTS for i in ITEMS}
    base_ids: set[str] = set()

    # --- Phase 0: genesis on A, initial sync A->B, then partition ---------
    clock = BASE_TS_MS
    for item in ITEMS:
        for field, value in (("min_stock", 10), ("shelf_life_days", 365)):
            clock += 60_000
            row = {
                "id": ulid(clock, rng_boot), "origin_device_id": BOOTSTRAP_ORIGIN,
                "updated_at": iso(clock), "kind": "field_edit", "depot_id": None,
                "dest_depot_id": None, "item_id": item, "type": None, "qty_signed": None,
                "field": field, "new_value": json.dumps(value),
                "supersedes_event_id": None, "ref_doc": "GENESIS", "actor": "import-sample",
                "occurred_at": iso(clock), "recorded_at": iso(clock), "note": "genesis master data",
            }
            store_a.append(row)
            base_ids.add(row["id"])
            part_a.known_heads[(item, field)] = row["id"]
    for item in ITEMS:
        clock += 60_000
        row = {
            "id": ulid(clock, rng_boot), "origin_device_id": BOOTSTRAP_ORIGIN,
            "updated_at": iso(clock), "kind": "stock", "depot_id": "depot-blida",
            "dest_depot_id": None, "item_id": item, "type": "receipt", "qty_signed": 200,
            "field": None, "new_value": None, "supersedes_event_id": None,
            "ref_doc": "GENESIS-RCPT", "actor": "import-sample",
            "occurred_at": iso(clock), "recorded_at": iso(clock), "note": "opening stock (sample)",
        }
        store_a.append(row)
        base_ids.add(row["id"])
        part_a.local_stock[("depot-blida", item)] += 200

    part_a.clock_ms = clock
    n_initial = anti_entropy_sync(store_a, store_b, rng_merge)
    part_b.local_stock = store_b.replay_stock()
    part_b.init_heads_from_store()
    part_b.clock_ms = clock  # both clocks start the partitioned morning together

    # --- Phase 1: offline divergent work on each partition ----------------
    generated_a: list[dict] = [part_a.stock_op() for _ in range(args.ops_per_device)]
    generated_b: list[dict] = [part_b.stock_op() for _ in range(args.ops_per_device)]

    injected: list[dict] = []  # ground truth: conflicts we deliberately inject
    conflict_items = ITEMS[0:12]
    for idx, item in enumerate(conflict_items):
        field = "min_stock" if idx % 2 == 0 else "shelf_life_days"
        if field == "min_stock":
            va, vb = 20 + idx * 3, 60 + idx * 3
        else:
            va, vb = 90 + idx * 10, 180 + idx * 10
        ea = part_a.field_edit(item, field, va, note="offline edit A (injected conflict)")
        eb = part_b.field_edit(item, field, vb, note="offline edit B (injected conflict)")
        injected.append({"entity_id": item, "field": field,
                         "a_event_id": ea["id"], "b_event_id": eb["id"]})

    # Non-conflicting edits: disjoint (entity, field) per device.
    extra_a = [part_a.field_edit(it, "min_stock", 15) for it in ITEMS[12:16]]
    extra_b = [part_b.field_edit(it, "shelf_life_days", 400) for it in ITEMS[16:20]]
    # Sequential edits by A only (chained supersedes) -> must NOT flag.
    seq1 = part_a.field_edit(ITEMS[12], "shelf_life_days", 300)
    seq2 = part_a.field_edit(ITEMS[12], "shelf_life_days", 301)

    expected_ids = set(base_ids)
    expected_ids |= {r["id"] for r in generated_a + generated_b}
    expected_ids |= {r["id"] for r in extra_a + extra_b + [seq1, seq2]}
    expected_ids |= {i["a_event_id"] for i in injected} | {i["b_event_id"] for i in injected}

    seq_note = f"sequential pair {seq1['id']}->{seq2['id']} must not flag"

    # --- Phase 2: reconnect + anti-entropy merge --------------------------
    t0 = time.perf_counter()
    moved_ab = anti_entropy_sync(store_b, store_a, rng_merge)  # B's events -> A
    moved_ba = anti_entropy_sync(store_a, store_b, rng_merge)  # A's events -> B
    merge_s = time.perf_counter() - t0

    # Idempotency: a second anti-entropy round must exchange nothing.
    again_ab = anti_entropy_sync(store_b, store_a, rng_merge)
    again_ba = anti_entropy_sync(store_a, store_b, rng_merge)

    # Duplicate-delivery probe: re-send 25 already-present events.
    dup_sent = 0
    dup_ignored = 0
    probe = store_b.all_events()[:25]
    for row in probe:
        dup_sent += 1
        if not store_a.append_ignore(row):
            dup_ignored += 1

    # Post-merge local derivation (never synced): replay + conflict scan.
    t1 = time.perf_counter()
    rows_a, rows_b = store_a.all_events(), store_b.all_events()
    conflicts_a, same_val_a = detect_conflicts(rows_a)
    conflicts_b, same_val_b = detect_conflicts(rows_b)
    persist_conflicts(store_a, conflicts_a)
    persist_conflicts(store_b, conflicts_b)
    levels_a = store_a.replay_stock()
    levels_b = store_b.replay_stock()
    derive_s = time.perf_counter() - t1

    hash_a, hash_b = canonical_hash(rows_a), canonical_hash(rows_b)
    ids_a, ids_b = store_a.id_set(), store_b.id_set()
    lost_a = sorted(expected_ids - ids_a)
    lost_b = sorted(expected_ids - ids_b)
    extra_a_ids = sorted(ids_a - expected_ids)
    extra_b_ids = sorted(ids_b - expected_ids)

    def flagged(inj: dict, conflicts: list[dict]) -> bool:
        want = {inj["a_event_id"], inj["b_event_id"]}
        return any((c["entity_id"] == inj["entity_id"] and c["field"] == inj["field"]
                    and {b["event_id"] for b in c["branches"]} == want)
                   for c in conflicts)

    injected_found_a = [flagged(i, conflicts_a) for i in injected]
    injected_found_b = [flagged(i, conflicts_b) for i in injected]

    # Append-only enforcement probe (UPDATE must abort; hash must not move).
    append_only_ok = False
    try:
        store_a.conn.execute("UPDATE events SET note='tamper' WHERE id=?", (rows_a[0]["id"],))
        store_a.conn.commit()
    except sqlite3.IntegrityError:
        store_a.conn.rollback()
        append_only_ok = canonical_hash(store_a.all_events()) == hash_a

    ops_by_type: dict[str, int] = {}
    for r in generated_a + generated_b:
        ops_by_type[r["type"]] = ops_by_type.get(r["type"], 0) + 1

    checks = [
        ("divergent stock ops >= 500", len(generated_a) + len(generated_b) >= 500,
         f"{len(generated_a) + len(generated_b)} stock ops (receipt/issue/transfer/adjust)"),
        ("zero lost events on A", len(lost_a) == 0, f"lost={len(lost_a)} of {len(expected_ids)}"),
        ("zero lost events on B", len(lost_b) == 0, f"lost={len(lost_b)} of {len(expected_ids)}"),
        ("no unexpected events on A", len(extra_a_ids) == 0, f"extra={len(extra_a_ids)}"),
        ("no unexpected events on B", len(extra_b_ids) == 0, f"extra={len(extra_b_ids)}"),
        ("byte-identical convergence (event-log hash)", hash_a == hash_b,
         f"A={hash_a[:16]}… B={hash_b[:16]}…"),
        ("derived stock identical on both devices", levels_a == levels_b,
         f"{sum(levels_a.values())} units total across {len(levels_a)} depot×item cells"),
        ("every injected conflict flagged (A)", all(injected_found_a),
         f"{sum(injected_found_a)}/{len(injected)}"),
        ("every injected conflict flagged (B)", all(injected_found_b),
         f"{sum(injected_found_b)}/{len(injected)}"),
        ("conflict sets identical on both devices",
         [c["conflict_id"] for c in conflicts_a] == [c["conflict_id"] for c in conflicts_b],
         f"{len(conflicts_a)} conflicts queued"),
        ("no conflict silently resolved", all(c["status"] == "needs_review" for c in conflicts_a),
         "all status=needs_review"),
        ("merge idempotent (2nd round moves 0)", again_ab == 0 and again_ba == 0,
         f"round2: B->A={again_ab} A->B={again_ba}"),
        ("duplicate delivery ignored", dup_ignored == dup_sent == 25,
         f"re-sent {dup_sent}, ignored {dup_ignored}"),
        ("append-only store rejects UPDATE", append_only_ok, "trigger RAISE(ABORT) verified"),
    ]
    verdict_pass = all(ok for _, ok, _ in checks)

    results = {
        "seed": args.seed,
        "ops_per_device": args.ops_per_device,
        "base_events": len(base_ids),
        "initial_sync_a_to_b_events": n_initial,
        "divergent_stock_ops": {"total": len(generated_a) + len(generated_b),
                                "device_a": len(generated_a), "device_b": len(generated_b),
                                "by_type_fallback_note": "issue/transfer fall back to receipt if local stock insufficient",
                                "by_type": ops_by_type},
        "field_edits_divergent": {"injected_conflict_edits": 2 * len(injected),
                                  "non_conflicting_edits": len(extra_a) + len(extra_b) + 2,
                                  "note": seq_note},
        "total_expected_events": len(expected_ids),
        "merge": {"events_b_to_a": moved_ab, "events_a_to_b": moved_ba,
                  "merge_seconds": round(merge_s, 4),
                  "derive_and_detect_seconds": round(derive_s, 4),
                  "second_round_events": again_ab + again_ba,
                  "duplicate_probe": {"resent": dup_sent, "ignored": dup_ignored}},
        "hashes_sha256": {"device_a": hash_a, "device_b": hash_b, "match": hash_a == hash_b},
        "lost_events": {"device_a": len(lost_a), "device_b": len(lost_b)},
        "conflicts": {"injected": len(injected),
                      "detected_on_a": len(conflicts_a), "detected_on_b": len(conflicts_b),
                      "injected_found_a": sum(injected_found_a),
                      "injected_found_b": sum(injected_found_b),
                      "same_value_forks": same_val_a,
                      "records": conflicts_a},
        "derived_stock_total_units": sum(levels_a.values()),
        "checks": [{"name": n, "pass": ok, "detail": d} for n, ok, d in checks],
        "verdict": "PASS" if verdict_pass else "FAIL",
        "ac5": "AC-5 PASS (simulation scope)" if verdict_pass else "AC-5 FAIL",
    }
    (out / "results.json").write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n")

    store_a.close()
    store_b.close()

    print(f"Tamwin week-1 sync spike — seed={args.seed} ops/device={args.ops_per_device}")
    print(f"Base (genesis) events: {len(base_ids)}  initial A->B sync: {n_initial}")
    print(f"Divergent stock ops: A={len(generated_a)} B={len(generated_b)} "
          f"total={len(generated_a) + len(generated_b)} by type={ops_by_type}")
    print(f"Injected conflicts: {len(injected)} pairs "
          f"(+{len(extra_a) + len(extra_b) + 2} non-conflicting field edits)")
    print(f"Merge: B->A {moved_ab} events, A->B {moved_ba} events, {merge_s * 1000:.1f} ms; "
          f"derive+detect {derive_s * 1000:.1f} ms; 2nd round moved {again_ab + again_ba}")
    print(f"Event-log SHA-256  A={hash_a}")
    print(f"Event-log SHA-256  B={hash_b}  match={hash_a == hash_b}")
    print(f"Lost events: A={len(lost_a)} B={len(lost_b)}  (expected union={len(expected_ids)})")
    print(f"Conflicts detected: A={len(conflicts_a)} B={len(conflicts_b)} "
          f"(injected={len(injected)}, found A={sum(injected_found_a)} B={sum(injected_found_b)})")
    print("-" * 72)
    for name, ok, detail in checks:
        print(f"[{'PASS' if ok else 'FAIL'}] {name} — {detail}")
    print("-" * 72)
    print(f"VERDICT: {results['ac5']}  (two-store simulation; see README limits)")
    print(f"Results: {out / 'results.json'}")
    return 0 if verdict_pass else 1


if __name__ == "__main__":
    sys.exit(main())
