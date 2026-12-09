"""Tamwin sync hub — FastAPI + stdlib sqlite3 (research prototype).

Endpoints (spec M-5 / section 5 envelope):
  GET  /health          liveness (shape unchanged from the stub)
  POST /sync/push       batch of events; idempotent insert by ULID;
                        returns accepted / duplicates / conflicts
  GET  /sync/pull       events after a server-arrival cursor (?since=&limit=)
  GET  /sync/conflicts  needs_review master-data fork records
  POST /plan            planner on a prepared matrix (contracts section 5)

Storage is append-only: there are deliberately no update/delete endpoints,
and the SQLite schema carries no-update/no-delete triggers (spike parity).

Honest limits: NO authentication, TLS or rate limiting. CORS is allowed
only for localhost dev origins (research prototype — has no auth, so never
expose this hub beyond a trusted local network). See server/README.md.
"""

from __future__ import annotations

import json
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import FastAPI, Query
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, model_validator

from store import EVENT_TYPES, SyncStore

ULID_PATTERN = r"^[0-9A-HJKMNP-TV-Z]{26}$"
_ULID_RE = re.compile(ULID_PATTERN)

# Hardening (repo-hardening audit B5): bound request sizes before any
# parsing/allocation so a reachable client cannot exhaust memory or disk
# with a huge /plan matrix or megabyte event strings.
MAX_BODY_BYTES = 2 * 1024 * 1024
MAX_NEW_VALUE_CHARS = 1024


class _BodySizeLimitMiddleware:
    """Reject bodies whose declared Content-Length exceeds the cap (413)."""

    def __init__(self, app: Any, max_bytes: int = MAX_BODY_BYTES) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope.get("type") == "http" and scope.get("method") in ("POST", "PUT", "PATCH"):
            for key, value in scope.get("headers", []):
                if key == b"content-length":
                    try:
                        size = int(value)
                    except (TypeError, ValueError):
                        size = 0
                    if size > self.max_bytes:
                        response = JSONResponse(
                            status_code=413,
                            content={
                                "error": "ERR_BODY_TOO_LARGE",
                                "detail": f"request body exceeds {self.max_bytes} byte limit",
                            },
                        )
                        await response(scope, receive, send)
                        return
                    break
        await self.app(scope, receive, send)


def _require_iso(value: str, field_name: str) -> None:
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(f"{field_name} is not an ISO-8601 timestamp: {value!r}") from None


EventTypeIn = Literal["receipt", "issue", "adjust", "transfer", "expire"]


class SyncEventIn(BaseModel):
    """One wire event (spec section 5 envelope, snake_case).

    Two kinds share the envelope, mirroring the spike's EVENT_COLUMNS:
    ``stock`` events move quantity; ``field_edit`` events set one master-data
    field on an item and chain via ``supersedes_event_id`` (a resolution edit
    lists every fork head in ``supersedes_event_ids``).
    """

    model_config = ConfigDict(extra="ignore")

    id: StrictStr = Field(pattern=ULID_PATTERN)
    origin_device_id: StrictStr = Field(min_length=1, max_length=128)
    updated_at: StrictStr = Field(min_length=1, max_length=64)
    kind: Literal["stock", "field_edit"] = "stock"
    depot_id: Optional[StrictStr] = Field(default=None, min_length=1, max_length=128)
    dest_depot_id: Optional[StrictStr] = Field(default=None, min_length=1, max_length=128)
    item_id: Optional[StrictStr] = Field(default=None, min_length=1, max_length=128)
    type: Optional[EventTypeIn] = None
    qty_signed: Optional[StrictInt] = None
    field: Optional[StrictStr] = Field(default=None, min_length=1, max_length=128)
    new_value: Any = None
    supersedes_event_id: Optional[StrictStr] = Field(default=None, pattern=ULID_PATTERN)
    supersedes_event_ids: Optional[list[StrictStr]] = Field(default=None, max_length=100)
    ref_doc: StrictStr = Field(min_length=1, max_length=256)
    actor: StrictStr = Field(max_length=256)
    occurred_at: StrictStr = Field(min_length=1, max_length=64)
    recorded_at: StrictStr = Field(min_length=1, max_length=64)
    note: StrictStr = Field(default="", max_length=1024)

    @model_validator(mode="after")
    def _check_shape(self) -> "SyncEventIn":
        for name in ("updated_at", "occurred_at", "recorded_at"):
            _require_iso(getattr(self, name), name)
        if "new_value" in self.model_fields_set and self.new_value is not None:
            try:
                serialized = json.dumps(self.new_value, ensure_ascii=False)
            except (TypeError, ValueError):
                raise ValueError("new_value must be JSON-serialisable") from None
            if len(serialized) > MAX_NEW_VALUE_CHARS:
                raise ValueError(
                    f"new_value serialized size exceeds {MAX_NEW_VALUE_CHARS} characters"
                )
        if not self.origin_device_id.strip():
            raise ValueError("origin_device_id must not be blank")
        if self.supersedes_event_ids:
            if len(set(self.supersedes_event_ids)) != len(self.supersedes_event_ids):
                raise ValueError("supersedes_event_ids contains duplicates")
            for parent in self.supersedes_event_ids:
                if not _ULID_RE.match(parent):
                    raise ValueError(f"supersedes_event_ids entry is not a ULID: {parent!r}")
        if self.kind == "stock":
            missing = [
                name for name, value in (
                    ("depot_id", self.depot_id),
                    ("item_id", self.item_id),
                    ("type", self.type),
                    ("qty_signed", self.qty_signed),
                ) if value is None
            ]
            if missing:
                raise ValueError(f"stock event missing required field(s): {', '.join(missing)}")
            if self.field is not None or self.new_value is not None:
                raise ValueError("stock event must not carry field/new_value")
            if self.supersedes_event_id is not None or self.supersedes_event_ids:
                raise ValueError("stock event must not carry supersedes_event_id(s)")
        else:  # field_edit
            missing = [
                name for name, value in (
                    ("item_id", self.item_id),
                    ("field", self.field),
                ) if value is None
            ]
            if missing:
                raise ValueError(f"field_edit event missing required field(s): {', '.join(missing)}")
            if "new_value" not in self.model_fields_set or self.new_value is None:
                raise ValueError("field_edit event requires a non-null new_value")
            stray = [
                name for name, value in (
                    ("depot_id", self.depot_id),
                    ("dest_depot_id", self.dest_depot_id),
                    ("type", self.type),
                    ("qty_signed", self.qty_signed),
                ) if value is not None
            ]
            if stray:
                raise ValueError(f"field_edit event must not carry: {', '.join(stray)}")
        return self


class PushRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    events: list[SyncEventIn] = Field(default_factory=list, max_length=1000)


def create_app(
    db_path: str | Path | None = None, enable_docs: bool | None = None
) -> FastAPI:
    resolved = (
        str(db_path)
        if db_path is not None
        else os.environ.get("TAMWIN_DB_PATH") or str(Path(__file__).with_name("tamwin.db"))
    )
    store = SyncStore(resolved)

    # B6: interactive docs/OpenAPI are opt-in (local dev only), off by default.
    if enable_docs is None:
        enable_docs = os.environ.get("TAMWIN_ENABLE_DOCS", "").strip().lower() in (
            "1",
            "true",
            "yes",
        )
    app = FastAPI(
        title="Tamwin hub",
        description=(
            "Optional sync hub for the offline-first Tamwin ledger. "
            "Append-only event ingest/pull with master-data conflict "
            "flagging, plus POST /plan on a prepared matrix. "
            "No auth — local research prototype only."
        ),
        docs_url="/docs" if enable_docs else None,
        redoc_url="/redoc" if enable_docs else None,
        openapi_url="/openapi.json" if enable_docs else None,
    )
    app.state.store = store
    app.add_middleware(_BodySizeLimitMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "http://localhost:3001",
            "http://127.0.0.1:3001",
        ],
        allow_methods=["GET", "POST"],
        allow_headers=["*"],
    )

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "service": "tamwin-hub-stub"}

    @app.post("/sync/push")
    def sync_push(body: PushRequest) -> dict[str, Any]:
        # Whole-batch validation already ran (pydantic), so a malformed
        # batch is rejected before any write: no partial batches land.
        events = [e.model_dump() for e in body.events]
        accepted_ids, duplicate_ids = store.insert_batch(events)
        conflicts, _same_value = store.conflicts()
        return {
            "accepted": len(accepted_ids),
            "duplicates": len(duplicate_ids),
            "accepted_ids": accepted_ids,
            "duplicate_ids": duplicate_ids,
            "conflicts": conflicts,
        }

    @app.get("/sync/pull")
    def sync_pull(
        since: int = Query(0, ge=0),
        limit: int = Query(500, ge=1, le=1000),
    ) -> dict[str, Any]:
        events, has_more = store.rows_since(since, limit)
        next_cursor = str(events[-1]["seq"]) if events else str(since)
        return {"events": events, "next_cursor": next_cursor, "has_more": has_more}

    @app.post("/plan")
    async def plan(body: dict[str, Any]) -> Any:
        """Planner endpoint (contracts section 5 shape).

        Accepts {matrix, scenario} (spike shape) or the contracts shape
        {matrix?, seed, depot, vehicles, stops, service_time_min?,
        solver_time_limit_s?} where stops are scenario drops. Delegates to
        server/planner.plan_routes on the prepared matrix (no graph
        building here). 200 FEASIBLE / 422 ERR_PLAN_INFEASIBLE with the
        honest planner result (violations included) / 422 ERR_PLAN_INPUT
        for malformed input / 503 when ortools is unavailable.
        """
        matrix = body.get("matrix")
        scenario_in = body.get("scenario")
        if isinstance(scenario_in, dict):
            scenario = dict(scenario_in)
        else:
            scenario = {
                k: body[k]
                for k in ("depot", "vehicles", "service_time_min", "seed")
                if k in body
            }
            if "stops" in body:
                scenario["drops"] = body["stops"]
            elif "drops" in body:
                scenario["drops"] = body["drops"]
        if not isinstance(matrix, dict):
            return JSONResponse(status_code=422, content={
                "error": "ERR_PLAN_INPUT", "field": "matrix",
                "detail": "matrix {distance_m, time_s} is required (prepared matrix, see fixtures/planner-matrix.json)",
            })
        try:
            from planner import plan_routes
        except Exception as exc:  # ortools missing in this environment
            return JSONResponse(status_code=503, content={
                "error": "ERR_PLANNER_UNAVAILABLE", "detail": str(exc),
            })
        time_limit = body.get("solver_time_limit_s", scenario.get("solver_time_limit_s", 10))
        try:
            if not isinstance(time_limit, (int, float)) or not (0 < float(time_limit) <= 30):
                raise ValueError("solver_time_limit_s must be in (0, 30]")
            result = plan_routes(matrix, scenario, time_limit_s=int(float(time_limit)))
        except (ValueError, KeyError, TypeError) as exc:
            return JSONResponse(status_code=422, content={
                "error": "ERR_PLAN_INPUT", "detail": str(exc),
            })
        if result.get("status") == "INFEASIBLE":
            return JSONResponse(status_code=422, content={
                "error": "ERR_PLAN_INFEASIBLE", "plan": result,
                "unserved": result.get("unserved", []),
                "violations": result.get("violations", []),
            })
        return {**result, "error": None}

    @app.get("/sync/conflicts")
    def sync_conflicts() -> dict[str, Any]:
        conflicts, same_value_forks = store.conflicts()
        return {
            "conflicts": conflicts,
            "count": len(conflicts),
            "same_value_forks": same_value_forks,
        }

    return app


app = create_app()

__all__ = [
    "app",
    "create_app",
    "SyncEventIn",
    "PushRequest",
    "EVENT_TYPES",
    "MAX_BODY_BYTES",
    "MAX_NEW_VALUE_CHARS",
]
