# Week-1 sync spike — AC-5 gate

**Verdict: AC-5 PASS, within the simulation scope stated below.** Zero lost
events, byte-identical convergence of the canonical event log on both
devices, and every injected same-field conflict flagged for review — measured
by the harness below, not estimated.

This is a **spike**, not the app. It proves (or fails to prove) one thing:
the partition-safe sync design in the v1 spec (M-2/M-5, AC-5). It is not
production readiness and it is not browser SQLite.

## Run it (one command)

```bash
python3 spikes/week1-sync/run.py
```

Stdlib-only Python (verified on Python 3.15.2 on this machine). No install
step, no network. Exit code `0` = PASS, `1` = FAIL. Options:
`--seed` (default `20261209`), `--ops-per-device` (default `310`).

Each run recreates `spikes/week1-sync/out/` containing `device_a.db`,
`device_b.db` (the two partition stores) and `results.json` (full machine-
readable results, including every conflict record).

## What the simulation is — honestly

- **Two independent stores, one process.** Each "device" is its own SQLite
  file (`device_a.db` / `device_b.db`) opened separately, with its own
  append-only `events` table. Devices edit only their own store while
  "partitioned". This is a faithful two-store simulation of the sync logic.
  It is **not** two browser profiles and **not** browser SQLite (WASM/OPFS).
- **Append-only ledger (M-2).** `events` has `BEFORE UPDATE` / `BEFORE
  DELETE` triggers that `RAISE(ABORT)`. The harness verifies an `UPDATE`
  attempt is rejected and the log hash does not move.
- **Spec data model.** Every event carries `id` (ULID: 48-bit ms timestamp +
  80-bit randomness, Crockford base32), `origin_device_id`, `updated_at`,
  plus the StockEvent fields (`depot_id`, `dest_depot_id`, `item_id`, `type`
  receipt/issue/transfer/adjust, `qty_signed`, `ref_doc`, `actor`,
  `occurred_at`, `recorded_at`, `note`). Stock is never edited; `stock_levels`
  is derived by replay and exists per-device only.
- **Seeded deterministic workload.** Genesis (40 item master-data edits +
  20 opening receipts) is created on A and synced to B, then the network
  "partitions". Each device then generates **310 offline stock operations**
  from a seeded PRNG (`random.Random(seed)`), on logical clocks starting at
  the same base time, so the run is fully reproducible. Issue/transfer
  quantities are bounded by the device's local view; if local stock is
  insufficient the op falls back to a receipt (counted by actual type).
- **Merge = anti-entropy over events only.** On "reconnect", each side
  computes the set difference of event ids and transfers **only missing
  events**, in shuffled batches of 37 (arrival order must not matter),
  inserted with `INSERT OR IGNORE` in one transaction per batch. Derived
  stock and the conflict queue are **never transferred** — each device
  recomputes them locally (replay + conflict scan) after merging.
- **Conflicts (M-5/D-1).** Stock events are append-only facts and never
  "conflict" — they union. Conflicts are *master-data field edits*: each
  `field_edit` event records the edit it supersedes. If, after merge, a
  (entity, field) has more than one head edit with different values, the
  partitions forked on that field. The harness emits a conflict record
  (`status=needs_review`, both branches side by side) and **never picks a
  winner**. Resolution logging / one-click UI are out of spike scope (no UI
  exists here); the queue record is the spike deliverable.

## Measured results (actual run output, seed 20261209)

```
Tamwin week-1 sync spike — seed=20261209 ops/device=310
Base (genesis) events: 60  initial A->B sync: 60
Divergent stock ops: A=310 B=310 total=620 by type={'issue': 210, 'transfer': 132, 'receipt': 174, 'adjust': 104}
Injected conflicts: 12 pairs (+10 non-conflicting field edits)
Merge: B->A 326 events, A->B 328 events, 194.4 ms; derive+detect 63.2 ms; 2nd round moved 0
Event-log SHA-256  A=6636fa270e0f71d6db12abd4ddd027fc2de583929f3eb89982aa17a5fe491ccb
Event-log SHA-256  B=6636fa270e0f71d6db12abd4ddd027fc2de583929f3eb89982aa17a5fe491ccb  match=True
Lost events: A=0 B=0  (expected union=714)
Conflicts detected: A=12 B=12 (injected=12, found A=12 B=12)
VERDICT: AC-5 PASS (simulation scope)
```

All 14 harness checks passed, including: zero lost events on both devices
(expected union 714 events = 60 genesis + 620 divergent stock ops + 34
divergent field edits), no unexpected events, derived stock identical on
both devices (6,250 units over 60 depot×item cells, no negative cell),
12/12 injected conflicts flagged on **both** devices, identical conflict
sets, merge idempotency (second anti-entropy round moves 0 events),
duplicate delivery (25 re-sent events, 25 ignored), and append-only
UPDATE rejection.

Reading the numbers precisely:

- **Byte-identical convergence** means the *canonical event-log
  serialization* (events sorted by `(occurred_at, id)`, JSON with sorted
  keys) hashes identically on both devices: SHA-256
  `6636fa27…a491ccb` on A and B. It does **not** claim the two SQLite
  *files* are byte-identical (page layout is an implementation detail).
- **Merge time 194.4 ms / derive+detect 63.2 ms** are from this run on
  this machine (n=1; committed `out/results.json`: `merge_seconds`
  0.1944, `derive_and_detect_seconds` 0.0632). Timings vary per
  run/machine; counts, hashes and conflict results are deterministic
  for a given seed and were reproduced across
  runs (same SHA-256 `6636fa27…`). A second seed was also run as a sanity
  check (`--seed 7 --ops-per-device 260`): 520 divergent ops, 0 lost,
  hashes matched, 12/12 conflicts flagged — PASS.
- **Conflicts detected = injected (12/12), no extras.** The 10
  non-conflicting edits (disjoint fields per device, plus a chained
  sequential-edit pair by A) correctly produced no conflict records.

## What this does NOT prove

- **Browser SQLite sync.** Nothing here exercises OPFS / sql.js-WASM stores,
  browser multi-tab locking, or storage eviction. The real v1 store
  (Next.js PWA, browser SQLite via WASM per M-1) still needs its own
  two-profile test before AC-5 can be claimed for the actual product.
- **Real transport.** Anti-entropy runs as in-process function calls on one
  filesystem. No network, no partial-connection failures, no chunked/resumed
  transfer, no authentication, no malformed-peer handling.
- **Crash/power-loss durability.** Batches insert transactionally, but no
  mid-batch kill, fsync, or disk-full behaviour is simulated.
- **Real clocks.** Logical deterministic clocks stand in for wall clocks;
  clock skew between devices (ULID timestamp ordering under skew) is not
  exercised.
- **Scale.** Id-set anti-entropy is O(n) in ids per round — fine at 714
  events, unproven at 10⁶. Single machine timing only.
- **Conflict UX.** Records are queued for review; the bilingual one-click
  conflict card (D-1) and resolution-as-ledger-event are not built or tested
  here. Field-edit conflicts cover item master data only.
- **Transfer semantics.** A transfer is modelled as one signed event with
  source + destination; paired in/out voucher semantics are not tested.

## Files

| Path | What |
|---|---|
| `run.py` | The harness (stdlib-only Python, single file) |
| `README.md` | This file |
| `out/results.json` | Machine-readable results of the last run (regenerated) |
| `out/device_a.db`, `out/device_b.db` | The two partition stores after merge (regenerated) |

Sample data only: fictional depot/item labels, no real stock data, no
affiliation. Research prototype spike.
