# Tamwin benchmarks (B-1 / B-2 / B-3)

Measured harnesses for three claims the spikes asserted qualitatively:
planning quality vs a spreadsheet-style baseline (B-1), sync convergence
at 1000 ops across partitions (B-2), and the ledger replay property
(B-3). Every number below is pasted from the committed
`results/b1.json` / `b2.json` / `b3.json` produced by the run that
generated this README; rerunning regenerates the requested benchmarks'
JSONs (timings move slightly, distances/hashes are deterministic — see
limits).

Sample/synthetic data only — no real stock, coordinates beyond the
committed spike scenario, or operational data.

## Run

```bash
benchmarks/run_benchmarks.sh          # B-1 + B-2 + B-3, foreground
benchmarks/run_benchmarks.sh b1       # one benchmark (b1|b2|b3)
```

Prerequisites (created once by the script, gitignored): a Python 3.11
venv at `benchmarks/.venv` with `server/requirements.txt` +
`server/requirements-dev.txt` (OR-Tools 9.15 wheel needs Python 3.11),
and `apps/web` dependencies for `sql.js` (B-3's LedgerStore case) via
`npm ci --ignore-scripts` in `apps/web`. Each script exits non-zero if
any of its assertions fail; the shell script propagates that.

Machine/date for the measured run pasted here: 2026-12-09, AMD Ryzen 7
3750H (8 CPUs visible to the OS), Linux 7.3.6-13-omarchy x86_64,
Python 3.11.16, Node v26.8.1, repo head `d0b8c7b` on top of origin
base `18dc28a` (the `git_sha` recorded inside each JSON). Full per-run
values are in the JSONs (`machine`, `generated_at_utc`).

Provenance: `d0b8c7b516e15c9d9c3bf42d9cbe8e2fd8575108` is the pre-rebase
measured commit recorded in the JSONs; it is not in current history —
`3d2460a` committed these JSONs on base `18dc28a`, and later HEAD
commits postdate this run. The tables below match the committed JSONs
(verified against them); rerun `benchmarks/run_benchmarks.sh` before
quoting them as current-HEAD numbers (distances/hashes are expected
to be unchanged; timings will move).

## B-1 — planning: OR-Tools vs modelled spreadsheet baseline

Inputs: `spikes/week1-routing/scenario.json` (8 drops, 3 vehicles,
Blida depot) + committed road matrix `spikes/week1-routing/results/matrix.json`.

**OR-Tools side** is the actual repo planner core
(`server/planner/planner.py: plan_routes`, time limit 10 s, n=5 runs).

**Baseline side is a MODELLED clerk-in-a-spreadsheet, in code**
(`benchmarks/b1_planner.py: modelled_clerk_baseline`): greedy
nearest-neighbour over straight-line haversine distances from the
scenario lat/lng, a modelled constant 50 km/h, all vehicles departing
at depot open, with manual capacity (kg/m³), range incl. return leg,
and time-window checks coded as eligibility filters; vehicles are
filled in fleet order. **It is not a human-timed exercise.** Its
runtimes below are the Python function's execution time and exclude
every human step (reading requests, entering data, looking up
coordinates, hand arithmetic, calls). No number in B-1 is a claim
about how fast a person plans.

Both plans are scored identically: stop order taken as-is, arrivals and
distances recomputed on the **road** matrix, feasibility by the repo's
independent verifier (`server/planner/verify.py: verify_plan`).

| | OR-Tools (repo planner) | Modelled clerk baseline |
|---|---|---|
| Runtime median (n=5) | 10.0044 s (values 10.2218, 10.0033, 10.0044, 10.0067, 10.0031) | 0.0003 s (function only — **not** human time) |
| Total road distance | 1,048,376 m (all 5 runs identical) | 1,050,129 m |
| Served | 8/8 every run | 8/8 |
| Road-verifier violations | 0 every run | 0 |
| Routes | T-01: 5→8→7→6 (732,408 m); T-02: 1→2→4→3 (315,968 m); T-03 unused | T-01: 1→2→3→4; T-02: 5→6→7→8; T-03 unused |

Read honestly:

- On **this** scenario the drops lie roughly along one corridor south
  of Blida, where greedy nearest-neighbour is near-optimal: the
  modelled baseline's road distance is only 1,753 m (0.17 %) above the
  solver's, and it happens to stay feasible on the road matrix too.
  B-1 does **not** show a large distance win for OR-Tools on this
  8-drop corridor, and one scenario cannot show one either way.
- What the modelled baseline *does* expose: its straight-line estimate
  was 843,346 m against 1,050,129 m on roads (−19.7 %) — a clerk
  planning on straight-line distances systematically underestimates
  distance/time; whether that breaks windows depends on slack.
- The solver's ~10 s median is the guided-local-search **time limit
  being consumed** (values cluster at the limit), not a measured
  "time to first feasible plan". Lower limits are a product choice.
- The modelled baseline's value is the verifier score (served,
  violations, road distance), not its function runtime.

### Human-timing protocol (for a real timed exercise later — not run here)

To measure a person rather than a model: give a trained clerk the same
8-drop request set on paper plus the spreadsheet template the depot
would actually use (no solver, no precomputed distances); start the
clock when the request sheet is handed over, stop it when the clerk
declares the plan final (loading sheets and phone calls included,
recorded separately); score the resulting plan with `verify_plan` on
the road matrix (served, violations, road distance, re-plans after a
simulated disruption if wanted). Repeat with ≥3 clerks × ≥2 shuffled
request sets, report median/range per clerk, and keep all data sample.
Only then can a human-vs-solver time comparison be quoted. Until that
exercise runs, quote none.

## B-2 — sync scale: 1000 mixed ops, 2 and 5 partitions

Code path: the actual server hub over FastAPI `TestClient`
(`server/main.py: create_app` + `server/store.py: SyncStore`;
POST `/sync/push` in batches of 100, GET `/sync/pull` paged,
GET `/sync/conflicts`). Each partition is its own hub instance with
its own temporary SQLite DB in one process (**in-process hub, not
browser profiles, not networked hubs**).

Generation (seed 20261209, exactly 1000 ops): 920 stock events
(receipt 367, issue 283, adjust 110, transfer 97, expire 63) + 80
field edits built to contain exactly **10 differing-value forks**
(expected `needs_review` conflicts), **5 same-value forks** (expected
unflagged) and 35 sequential chained edits (expected unflagged). Ops
are shuffled (seeded) into P shards; after the initial shard push,
anti-entropy gossip (pull full log, push only missing ids) repeats
until a full round moves 0. Convergence hash = SHA-256 over pulled
envelopes sorted by (occurred_at, id), keys sorted, hub `seq`
excluded (arrival order legitimately differs per partition).

| partitions | initial push | gossip push | gossip pull | final pull | rounds | lost | conflicts | convergence SHA-256 |
|---|---|---|---|---|---|---|---|---|
| 2 | 0.2272 s | 0.2542 s | 0.1901 s | 0.2187 s | 2 | [0, 0] | [10, 10] | `2e17b527bbf46b4f…b0da3` (full hash in JSON, equal on both) |
| 5 | 0.2423 s | 1.2526 s | 0.409 s | 0.3661 s | 2 | [0, 0, 0, 0, 0] | [10, 10, 10, 10, 10] | same hash, equal on all 5 |

Also asserted: no unexpected events; conflict-id sets identical per
partition; same-value forks = 5 per partition; net accepted across all
phases = 1000×P (gossip duplicates 0 — missing-only pushes). The full
hash is identical between the p=2 and p=5 runs because it hashes the
event payload set, not the topology.

Limits: TestClient is in-process (no sockets, no TLS, no auth — the
hub has none by design), one OS process, tempdir SQLite. This proves
hub push/pull/merge semantics at 1000 ops; it does not prove browser
IndexedDB/sql.js behaviour or multi-machine networking (the week-1
spike covers two-store simulation; browser-profile sync remains
separate verification).

## B-3 — ledger replay property

Code paths: `apps/web/src/lib/replay.ts: replay()` (pure TS),
`apps/web/src/lib/store/ledgerStore.ts: store.replay()` (SQL over
`stock_events`, seeded via `seed.ts: seedFromEvents`, sql.js),
and `apps/web/src/lib/sync/sync.ts: mergeEvents()` for the
duplicate-delivery layer. Fixture: `fixtures/events.json` (13 sample
events). Baseline totals (all paths agree): byType
`{receipt: 550, issue: -457, transfer: -100, adjust: 7, expire: 0}`,
grandNet **100**, 13 events; per-item on-hand: Ciment 135,
Acier 45, Câble 210, Boulons −290.

Cases (all 9 checks in `results/b3.json`, all asserted, exit 0 only if
all pass):

| Case | Result |
|---|---|
| `replay.ts` baseline matches hand-computed fixture totals | byType `{receipt: 550, issue: -457, transfer: -100, adjust: 7, expire: 0}`, grandNet 100, 13 events |
| export → replay (JSON round-trip) reproduces `replay.ts` figures exactly | JSON stringify/parse round-trip deep-equal |
| shuffled order replays to identical `replay.ts` totals | 3 seeded shuffles identical (byItem compared order-sorted) |
| `replay.ts` alone does NOT dedupe (documented layering) | duplicated input doubles grandNet 100 → 200: dedupe belongs to merge/store layers |
| duplicate deliveries collapse via sync `mergeEvents` (by ULID), then replay identical | 26 deliveries (each ×2, shuffled) → merged 13 → grandNet 100 |
| `mergeEvents` is direction-independent | `mergeEvents(a,b)` ids == `mergeEvents(b,a)` ids |
| LedgerStore seeded replay matches `replay.ts` figures | store grandNet 100, byType as baseline |
| LedgerStore `exportBytes`→`importBytes` replay identical | bytes round-trip deep-equal; re-seed after restore still 13 events, same replay |
| LedgerStore seeded from shuffled fixture replays to identical totals | shuffled seed → identical byType/grandNet/byItem |

Honest layering finding, asserted rather than hidden: **`replay.ts`
alone does not dedupe** — feeding it a doubled list doubles grandNet
(100 → 200). Idempotence by ULID lives in the layers around it:
sync `mergeEvents` set-union (this benchmark), the hub's
`INSERT OR IGNORE` by id (B-2), and the LedgerStore's primary key +
seed-once guard. Any future caller that feeds raw duplicated lists
straight into `replay()` will double-count.

Timings (this machine): `replay.ts` median 0.0048 ms over 1000
iterations on the 13-event fixture; LedgerStore seed+replay 53.0 ms
(sql.js engine start dominates). These are fixture-scale numbers, not
a scaling claim.

## Regenerating

`results/*.json` are regenerated for each requested benchmark on every
run of that benchmark (`run_benchmarks.sh b1|b2|b3` touches only that
target) and should be committed with any README table updates; if a
rerun's timings differ from the tables above, paste the new JSON
values (distances and the B-2 hash
should not move; if they do, that is a finding, investigate before
committing).
