#!/usr/bin/env python3
"""B-2 — sync scale: 1000 mixed ops, 2- and 5-partition convergence.

Code path used (actual repo code, not a reimplementation):
the server hub via FastAPI TestClient — ``server/main.py create_app`` +
``server/store.py SyncStore`` (POST /sync/push, GET /sync/pull,
GET /sync/conflicts). Each partition is its own hub instance with its
own temporary SQLite DB, in one process, in-process HTTP (TestClient):
this is NOT two browser profiles and NOT networked hubs.

Model: 1000 seeded mixed ops (stock events + field_edit chains/forks)
are sharded across P partition hubs. Then anti-entropy gossip runs:
each partition pulls every other partition's full log (paged by the
hub cursor) and pushes only the ids it is missing into its own hub,
repeating until a full round moves nothing. Convergence is proven by
a canonical SHA-256 over the pulled event envelopes (sorted by
(occurred_at, id), keys sorted, hub-assigned ``seq`` excluded because
arrival order legitimately differs per partition) being identical on
every partition, plus zero lost events against the generated id set.

Conflicts: 10 differing-value forks are injected by construction, so
every converged partition must flag exactly those 10 (needs_review);
5 same-value forks must NOT flag (hub counts them separately).

Run:  benchmarks/.venv/bin/python benchmarks/b2_sync.py
Exit 0 only if all assertions hold.
"""
from __future__ import annotations

import hashlib
import json
import os
import platform
import random
import statistics
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

BENCH_DIR = Path(__file__).resolve().parent
REPO_ROOT = BENCH_DIR.parent
RESULTS_DIR = BENCH_DIR / "results"

sys.path.insert(0, str(REPO_ROOT / "server"))
from fastapi.testclient import TestClient  # noqa: E402
from main import create_app  # noqa: E402

SEED = 20261209
TOTAL_OPS = 1000
PARTITIONS = (2, 5)
BATCH = 100
BASE = datetime(2026, 12, 9, 8, 0, tzinfo=timezone.utc)
DEPOTS = ["depot-blida", "depot-djelfa", "depot-laghouat"]
ITEMS = [f"item-{i:02d}" for i in range(1, 11)]
DEVICES = ["device-a", "device-b", "device-c", "device-d", "device-e"]


def ulid(n: int) -> str:
    """Deterministic ULID-shaped id (26 Crockford digits), as in server tests."""
    return f"{n:026d}"


def iso(minutes: int) -> str:
    return (BASE + timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%SZ")


def stock_event(n: int, rng: random.Random) -> dict:
    typ = rng.choices(
        ["receipt", "issue", "adjust", "transfer", "expire"],
        weights=[40, 30, 12, 12, 6], k=1)[0]
    qty = rng.randint(1, 40)
    if typ in ("issue", "expire"):
        qty_signed = -qty
    elif typ == "adjust":
        qty_signed = rng.choice([q for q in range(-10, 11) if q != 0])
    elif typ == "transfer":
        qty_signed = -qty
    else:
        qty_signed = qty
    depot = rng.choice(DEPOTS)
    dest = rng.choice([d for d in DEPOTS if d != depot]) if typ == "transfer" else None
    minute = n  # occurred order follows generation order (stable, seeded)
    return {
        "id": ulid(n),
        "origin_device_id": rng.choice(DEVICES),
        "updated_at": iso(minute),
        "kind": "stock",
        "depot_id": depot,
        "dest_depot_id": dest,
        "item_id": rng.choice(ITEMS),
        "type": typ,
        "qty_signed": qty_signed,
        "field": None,
        "new_value": None,
        "supersedes_event_id": None,
        "ref_doc": f"OP-{n:04d}",
        "actor": "clerk-sample",
        "occurred_at": iso(minute),
        "recorded_at": iso(minute),
        "note": "benchmark sample (no real data)",
    }


def field_edit(n: int, *, entity: str, field: str, value,
               supersedes: str | None = None, origin: str = "device-a") -> dict:
    return {
        "id": ulid(n),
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
        "note": "benchmark master-data edit (sample)",
    }


def generate_ops() -> tuple[list[dict], dict]:
    """Exactly TOTAL_OPS mixed ops with known conflict structure.

    Layout (ids are sequential, so the plan is auditable):
      920 stock events                        ids 1..920
       10 fork genesis edits (value 10)       ids 921..930   (entity=fork item, field=min_stock)
       20 differing-value fork branches       ids 931..950   (10 pairs, values 20 vs 60*k)
        5 same-value fork genesis edits       ids 951..955   (entity=same item, field=min_stock)
       10 same-value fork branches            ids 956..965   (5 pairs, both value 42)
       35 sequential chain edits              ids 966..1000  (5 fields x 7 chained edits)
    Expected after convergence: 10 needs_review conflicts, 5 same-value forks.

    Fork/chain edits are then shuffled into partitions by the caller.
    """
    rng = random.Random(SEED)
    ops: list[dict] = [stock_event(n, rng) for n in range(1, 921)]

    fork_entities = [f"fork-item-{k:02d}" for k in range(1, 11)]
    genesis = [field_edit(920 + k, entity=fork_entities[k - 1], field="min_stock", value=10)
               for k in range(1, 11)]
    ops += genesis
    branches = []
    n = 930
    for k, entity in enumerate(fork_entities, start=1):
        n += 1
        branches.append(field_edit(n, entity=entity, field="min_stock", value=20,
                                   supersedes=ulid(920 + k), origin="device-a"))
        n += 1
        branches.append(field_edit(n, entity=entity, field="min_stock", value=50 + 10 * k,
                                   supersedes=ulid(920 + k), origin="device-b"))
    assert n == 950, n
    ops += branches

    same_entities = [f"same-item-{k:02d}" for k in range(1, 6)]
    ops += [field_edit(950 + k, entity=same_entities[k - 1], field="min_stock", value=10)
            for k in range(1, 6)]
    n = 955
    for k, entity in enumerate(same_entities, start=1):
        n += 1
        ops.append(field_edit(n, entity=entity, field="min_stock", value=42,
                              supersedes=ulid(950 + k), origin="device-a"))
        n += 1
        ops.append(field_edit(n, entity=entity, field="min_stock", value=42,
                              supersedes=ulid(950 + k), origin="device-b"))
    assert n == 965, n

    n = 965
    for c in range(5):
        entity = f"chain-item-{c + 1:02d}"
        parent = None
        for step in range(7):
            n += 1
            ops.append(field_edit(n, entity=entity, field="min_stock", value=100 + step,
                                  supersedes=parent, origin="device-c"))
            parent = ulid(n)
    assert n == 1000 == TOTAL_OPS, n
    assert len(ops) == TOTAL_OPS
    assert len({o["id"] for o in ops}) == TOTAL_OPS

    by_kind: dict[str, int] = {}
    by_type: dict[str, int] = {}
    for o in ops:
        by_kind[o["kind"]] = by_kind.get(o["kind"], 0) + 1
        if o["kind"] == "stock":
            by_type[o["type"]] = by_type.get(o["type"], 0) + 1
    meta = {
        "seed": SEED, "total_ops": TOTAL_OPS,
        "by_kind": by_kind, "stock_by_type": by_type,
        "injected_differing_forks": 10, "injected_same_value_forks": 5,
        "sequential_chain_edits": 35,
    }
    return ops, meta


def push_batches(client, events: list[dict]) -> tuple[float, int, int]:
    """Push in BATCH-sized requests. Returns (seconds, accepted, duplicates)."""
    t0 = time.perf_counter()
    accepted = duplicates = 0
    for i in range(0, len(events), BATCH):
        chunk = events[i:i + BATCH]
        resp = client.post("/sync/push", json={"events": chunk})
        assert resp.status_code == 200, resp.text[:500]
        body = resp.json()
        accepted += body["accepted"]
        duplicates += body["duplicates"]
    return time.perf_counter() - t0, accepted, duplicates


def pull_all(client) -> tuple[list[dict], float]:
    t0 = time.perf_counter()
    events: list[dict] = []
    cursor = "0"
    while True:
        resp = client.get("/sync/pull", params={"since": cursor, "limit": 250})
        assert resp.status_code == 200, resp.text[:500]
        body = resp.json()
        events.extend(body["events"])
        cursor = body["next_cursor"]
        if not body["has_more"]:
            break
    return events, time.perf_counter() - t0


def canonical_hash(events: list[dict]) -> str:
    """SHA-256 over pulled envelopes sorted by (occurred_at, id), keys
    sorted, hub ``seq`` excluded (arrival order differs per partition
    by construction; the event payload must not)."""
    rows = []
    for e in events:
        row = {k: v for k, v in e.items() if k != "seq"}
        rows.append(row)
    ordered = sorted(rows, key=lambda r: (r["occurred_at"], r["id"]))
    blob = json.dumps(ordered, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def run_partition_count(ops: list[dict], p: int, workdir: Path) -> dict:
    rng = random.Random(SEED + p)
    shards: list[list[dict]] = [[] for _ in range(p)]
    shuffled = list(ops)
    rng.shuffle(shuffled)
    for i, op in enumerate(shuffled):
        shards[i % p].append(op)

    clients = []
    for idx in range(p):
        app = create_app(workdir / f"p{p}-hub{idx}.db")
        clients.append(TestClient(app))

    per_partition = []
    expected_ids = {o["id"] for o in ops}

    # Phase 1: each partition hub receives only its shard.
    push_total = 0.0
    for idx, client in enumerate(clients):
        secs, accepted, duplicates = push_batches(client, shards[idx])
        push_total += secs
        per_partition.append({
            "partition": idx, "shard_ops": len(shards[idx]),
            "initial_push_s": round(secs, 4),
            "initial_accepted": accepted, "initial_duplicates": duplicates,
        })

    # Phase 2: anti-entropy gossip rounds until a full round moves 0.
    gossip_push_s = 0.0
    gossip_pull_s = 0.0
    gossip_accepted = 0
    gossip_duplicates = 0
    rounds = 0
    while True:
        rounds += 1
        moved_this_round = 0
        pulls = []
        for idx, client in enumerate(clients):
            pulled, secs = pull_all(client)
            gossip_pull_s += secs
            pulls.append(pulled)
        id_sets = [{e["id"] for e in pulled} for pulled in pulls]
        for dst_idx, client in enumerate(clients):
            missing_ids: set[str] = set()
            by_id: dict[str, dict] = {}
            for src_idx in range(p):
                if src_idx == dst_idx:
                    continue
                for e in pulls[src_idx]:
                    if e["id"] not in id_sets[dst_idx] and e["id"] not in missing_ids:
                        missing_ids.add(e["id"])
                        by_id[e["id"]] = {k: v for k, v in e.items() if k != "seq"}
            if missing_ids:
                to_send = [by_id[eid] for eid in sorted(missing_ids)]
                secs, accepted, duplicates = push_batches(client, to_send)
                gossip_push_s += secs
                gossip_accepted += accepted
                gossip_duplicates += duplicates
                moved_this_round += accepted
        if moved_this_round == 0:
            break
        assert rounds <= p + 2, f"gossip did not converge for p={p}: rounds={rounds}"

    # Phase 3: verify each partition.
    final_pull_s = 0.0
    hashes = []
    lost_counts = []
    extra_counts = []
    conflict_counts = []
    conflict_hashes = []
    same_value_forks = []
    total_accepted_all_phases = gossip_accepted + sum(x["initial_accepted"] for x in per_partition)
    for idx, client in enumerate(clients):
        events, secs = pull_all(client)
        final_pull_s += secs
        hashes.append(canonical_hash(events))
        ids = {e["id"] for e in events}
        lost_counts.append(len(expected_ids - ids))
        extra_counts.append(len(ids - expected_ids))
        cbody = client.get("/sync/conflicts").json()
        conflict_counts.append(cbody["count"])
        same_value_forks.append(cbody["same_value_forks"])
        conflict_hashes.append(hashlib.sha256(
            json.dumps(sorted(c["conflict_id"] for c in cbody["conflicts"]),
                       separators=(",", ":")).encode()).hexdigest())

    for c in clients:
        c.close()

    return {
        "partitions": p,
        "ops_per_partition_shard": [len(s) for s in shards],
        "initial_push_s_total": round(push_total, 4),
        "gossip_rounds": rounds,
        "gossip_push_s_total": round(gossip_push_s, 4),
        "gossip_pull_s_total": round(gossip_pull_s, 4),
        "gossip_accepted": gossip_accepted,
        "gossip_duplicates": gossip_duplicates,
        "final_pull_s_total": round(final_pull_s, 4),
        "events_per_partition": TOTAL_OPS,
        "lost_per_partition": lost_counts,
        "extra_per_partition": extra_counts,
        "convergence_hashes_sha256": hashes,
        "convergence_hash_equal": len(set(hashes)) == 1,
        "conflict_counts": conflict_counts,
        "conflict_id_sets_equal": len(set(conflict_hashes)) == 1,
        "same_value_forks_per_partition": same_value_forks,
        "total_accepted_all_phases": total_accepted_all_phases,
        "per_partition_initial": per_partition,
    }


def main() -> int:
    ops, meta = generate_ops()
    checks: list[dict] = []

    def check(name: str, ok: bool, detail: str) -> None:
        checks.append({"name": name, "pass": bool(ok), "detail": detail})

    check("exactly 1000 unique seeded ops", len(ops) == TOTAL_OPS
          and len({o["id"] for o in ops}) == TOTAL_OPS,
          f"ops={len(ops)} by_kind={meta['by_kind']} by_type={meta['stock_by_type']}")

    results_by_p = {}
    with tempfile.TemporaryDirectory(prefix="tamwin-b2-") as td:
        for p in PARTITIONS:
            results_by_p[p] = run_partition_count(ops, p, Path(td))

    for p in PARTITIONS:
        r = results_by_p[p]
        check(f"p={p} zero lost events", all(v == 0 for v in r["lost_per_partition"]),
              f"lost={r['lost_per_partition']}")
        check(f"p={p} no unexpected events", all(v == 0 for v in r["extra_per_partition"]),
              f"extra={r['extra_per_partition']}")
        check(f"p={p} convergence hash equal all partitions",
              r["convergence_hash_equal"], f"hash={r['convergence_hashes_sha256'][0][:16]}…")
        check(f"p={p} expected conflicts flagged on every partition",
              all(v == 10 for v in r["conflict_counts"])
              and r["conflict_id_sets_equal"],
              f"conflicts={r['conflict_counts']} (expect 10)")
        check(f"p={p} same-value forks converge unflagged",
              all(v == 5 for v in r["same_value_forks_per_partition"]),
              f"same_value_forks={r['same_value_forks_per_partition']}")
        check(f"p={p} gossip moves every op exactly once net",
              r["total_accepted_all_phases"] == TOTAL_OPS * p,
              f"accepted_all_phases={r['total_accepted_all_phases']} (=1000×{p})")

    git_sha = subprocess.run(
        ["git", "-C", str(REPO_ROOT), "rev-parse", "HEAD"],
        capture_output=True, text=True).stdout.strip()

    results = {
        "benchmark": "B-2 sync scale (1000 mixed ops, 2 and 5 partitions)",
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "machine": {
            "platform": platform.platform(),
            "python": platform.python_version(),
            "cpu_count": os.cpu_count(),
            "git_sha": git_sha,
        },
        "code_path": ("server hub via FastAPI TestClient: server/main.py create_app "
                      "+ server/store.py SyncStore (POST /sync/push, GET /sync/pull, "
                      "GET /sync/conflicts); scheduler/glue in benchmarks/b2_sync.py"),
        "honest_limits": ("in-process TestClient hub instances (one temp SQLite DB "
                          "each), no browser profiles, no network"),
        "generation": meta,
        "by_partitions": {str(p): results_by_p[p] for p in PARTITIONS},
        "checks": checks,
        "verdict": "PASS" if all(c["pass"] for c in checks) else "FAIL",
    }

    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    out = RESULTS_DIR / "b2.json"
    out.write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n")

    for p in PARTITIONS:
        r = results_by_p[p]
        print(f"B-2 p={p}: initial push {r['initial_push_s_total']}s, gossip push "
              f"{r['gossip_push_s_total']}s pull {r['gossip_pull_s_total']}s "
              f"in {r['gossip_rounds']} rounds, final pull {r['final_pull_s_total']}s; "
              f"lost={r['lost_per_partition']} conflicts={r['conflict_counts']} "
              f"hash={r['convergence_hashes_sha256'][0][:16]}… equal={r['convergence_hash_equal']}")
    for c in checks:
        print(f"[{'PASS' if c['pass'] else 'FAIL'}] {c['name']} — {c['detail']}")
    print(f"VERDICT: {results['verdict']}  results: {out}")
    return 0 if results["verdict"] == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
