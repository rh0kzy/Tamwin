# server/ — FastAPI sync hub

Optional hub (spec M-5) for the offline-first Tamwin ledger: device stores
push append-only events here and pull what they are missing. The web app
calls this hub when online (sync push/pull/conflicts + `POST /plan`); it
also works fully offline without it.

## Endpoints

| Endpoint | What it does |
|---|---|
| `GET /health` | `{"status": "ok", "service": "tamwin-hub-stub"}` (shape kept from the stub) |
| `POST /sync/push` | Body `{"events": [...]}` (max 1000). Whole-batch validation first — a malformed batch gets `422` and **nothing is written**. Idempotent insert by event `id` (`INSERT OR IGNORE`). Returns `{accepted, duplicates, accepted_ids, duplicate_ids, conflicts}` where `conflicts` is the current `needs_review` list after the batch. |
| `GET /sync/pull?since=<seq>&limit=<n>` | Events with hub-assigned `seq > since`, in arrival order, plus `next_cursor` (string seq) and `has_more`. `since` defaults to `0`, `limit` to 500 (max 1000). |
| `GET /sync/conflicts` | `{conflicts, count, same_value_forks}` — master-data forks awaiting human review. |
| `POST /plan` | Body `{matrix, scenario}` or `{matrix, seed, depot, vehicles, stops[]}` (matrix required — prepared matrix, no graph building here). `200` feasible planner result; `422 ERR_PLAN_INFEASIBLE {plan, unserved, violations}`; `422 ERR_PLAN_INPUT` (missing/invalid matrix or input, `solver_time_limit_s` must be in (0, 30]; planner caps 256 nodes / 255 drops / 100 vehicles, finite non-negative numbers); `503 ERR_PLANNER_UNAVAILABLE` if ortools is unavailable; `413` for bodies over 2 MiB. |

There are deliberately **no update/delete endpoints**, and the SQLite schema
rejects `UPDATE`/`DELETE` with triggers (append-only ledger, spike parity).

### Event envelope (spec section 5, snake_case)

Every event: `id` (ULID, 26 chars Crockford), `origin_device_id`,
`updated_at`, `kind`, `item_id`, `ref_doc`, `actor`, `occurred_at`,
`recorded_at`, `note` (default `""`). Timestamps must be ISO-8601.

- `kind: "stock"` — also `depot_id`, optional `dest_depot_id`, `type`
  (`receipt|issue|adjust|transfer|expire`), integer `qty_signed`.
  Stock events must not carry field-edit data.
- `kind: "field_edit"` — also `field`, non-null `new_value` (any JSON value),
  optional `supersedes_event_id`, and optional `supersedes_event_ids`
  (list of ULIDs) used by resolution edits to supersede every fork head.
  Must not carry depot/type/qty.

Pull responses add the hub-assigned `seq` (arrival order — *not*
`occurred_at` order, so late-arriving older events are never stranded
behind a cursor). Clients re-sort locally; the TS lib
(`apps/web/src/lib/sync/`) merges by `(occurred_at, id)` and dedupes by `id`.
`seq` is ignored if echoed back on push.

### Conflicts

Same rule as the week-1 spike (`spikes/week1-sync/run.py`,
`detect_conflicts`): field edits for one (entity, field) form a chain via
`supersedes_event_id`; heads are edits nobody superseded. More than one head
with differing values is a fork → one `needs_review` record
(`conflict_id`, `entity_id`, `field`, `fork_parent_ids`, `branches[]` with
event id / origin device / value / `updated_at`). Same-value forks converge
silently (counted in `same_value_forks`); sequential chains never flag.
Resolution = push a new `field_edit` superseding all heads with the chosen
value (see `buildResolutionFieldEdit` in the TS lib).

One deliberate deviation from the spike: the `conflict_id` fingerprint is
FNV-1a 64-bit (shared byte-for-byte with the browser TS lib, which cannot do
synchronous SHA-256) instead of the spike's truncated SHA-256. Fork rule and
record shape are unchanged.

## Honest limits

- **No auth, TLS, or rate limiting.** CORS is restricted to localhost
  dev origins (`localhost:3000/3001`). This is a local research
  prototype: never expose it beyond a trusted local network, never put real
  stock data in it. Any client that can reach the port can push/pull
  everything. There are no security claims.
- Single-process prototype: one SQLite file (`TAMWIN_DB_PATH` env, default
  `server/tamwin.db`), one lock serialising access, `list`-then-compute
  conflict scans. Fine for lab sync tests; not a production design.
- Derived stock levels are never stored or synced here — replay stays local
  (store / TS lib), per spec section 5.
- Batches cap at 1000 events; pull pages cap at 1000.

## Run it

Locally (Python 3.11 — the OR-Tools 9.15 wheel pin; sync-only
installs also work on newer Pythons, `/plan` does not):

```bash
pip install -r server/requirements.txt
uvicorn main:app --app-dir server --port 8000
# then: curl http://localhost:8000/health
# push: curl -X POST http://localhost:8000/sync/push -H 'content-type: application/json' \
#         -d '{"events":[{"id":"01J...","origin_device_id":"dev-a","updated_at":"2026-12-09T08:00:00Z","kind":"stock","depot_id":"depot-blida","item_id":"item-01","type":"receipt","qty_signed":5,"ref_doc":"RCPT-1","actor":"clerk","occurred_at":"2026-12-09T08:00:00Z","recorded_at":"2026-12-09T08:00:00Z","note":"sample"}]}'
# pull: curl 'http://localhost:8000/sync/pull?since=0'
```

Or via Docker from the repo root:

```bash
docker compose up
# web on http://localhost:3000, hub on http://localhost:8000/health
```

Note: the compose `server` service persists its DB on the
`tamwin-hub-data` volume (`TAMWIN_DB_PATH=/data/tamwin.db`).

## Tests

```bash
pip install -r server/requirements.txt -r server/requirements-dev.txt
python3 -m pytest server/tests -q
```

Covers: push idempotence (including duplicate-in-batch), pull cursor paging
and arrival-order semantics, fork flagging / sequential chains /
same-value forks / resolution clearing, malformed batches rejected with no
partial write, append-only triggers, absence of mutation endpoints, and
`/plan` feasible/infeasible/malformed + localhost CORS
(`server/tests/test_plan.py`).
The TS mirror invariants live in `apps/web/src/lib/sync/sync.test.mjs`.
