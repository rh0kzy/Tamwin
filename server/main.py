"""Tamwin sync hub — FastAPI + stdlib sqlite3 (research prototype).

Endpoints (spec M-5 / section 5 envelope):
  GET  /health          liveness (shape unchanged from the stub)
  POST /sync/push       batch of events; idempotent insert by ULID;
                        returns accepted / duplicates / conflicts
  GET  /sync/pull       events after a server-arrival cursor (?since=&limit=)
  GET  /sync/conflicts  needs_review master-data fork records

Storage is append-only: there are deliberately no update/delete endpoints,
and the SQLite schema carries no-update/no-delete triggers (spike parity).

Honest limits: NO authentication, TLS, CORS or rate limiting. This hub is a
local research prototype — never expose it beyond a trusted local network.
See server/README.md.
"""

from __future__ import annotations

import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import FastAPI, Query
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, model_validator

from store import EVENT_TYPES, SyncStore

ULID_PATTERN = r"^[0-9A-HJKMNP-TV-Z]{26}$"
_ULID_RE = re.compile(ULID_PATTERN)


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
    origin_device_id: StrictStr = Field(min_length=1)
    updated_at: StrictStr = Field(min_length=1)
    kind: Literal["stock", "field_edit"] = "stock"
    depot_id: Optional[StrictStr] = Field(default=None, min_length=1)
    dest_depot_id: Optional[StrictStr] = Field(default=None, min_length=1)
    item_id: Optional[StrictStr] = Field(default=None, min_length=1)
    type: Optional[EventTypeIn] = None
    qty_signed: Optional[StrictInt] = None
    field: Optional[StrictStr] = Field(default=None, min_length=1)
    new_value: Any = None
    supersedes_event_id: Optional[StrictStr] = Field(default=None, pattern=ULID_PATTERN)
    supersedes_event_ids: Optional[list[StrictStr]] = None
    ref_doc: StrictStr
    actor: StrictStr
    occurred_at: StrictStr = Field(min_length=1)
    recorded_at: StrictStr = Field(min_length=1)
    note: StrictStr = ""

    @model_validator(mode="after")
    def _check_shape(self) -> "SyncEventIn":
        for name in ("updated_at", "occurred_at", "recorded_at"):
            _require_iso(getattr(self, name), name)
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


def create_app(db_path: str | Path | None = None) -> FastAPI:
    resolved = (
        str(db_path)
        if db_path is not None
        else os.environ.get("TAMWIN_DB_PATH") or str(Path(__file__).with_name("tamwin.db"))
    )
    store = SyncStore(resolved)

    app = FastAPI(
        title="Tamwin hub",
        description=(
            "Optional sync hub for the offline-first Tamwin ledger. "
            "Append-only event ingest/pull with master-data conflict "
            "flagging. No auth — local research prototype only."
        ),
    )
    app.state.store = store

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

__all__ = ["app", "create_app", "SyncEventIn", "PushRequest", "EVENT_TYPES"]
