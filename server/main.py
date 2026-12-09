"""Tamwin hub — STUB.

This is a placeholder FastAPI app exposing a single /health endpoint.
Sync ingest is NOT implemented yet, and there are deliberately no
auth/security claims: do not expose this stub beyond local development.
"""

from fastapi import FastAPI

app = FastAPI(
    title="Tamwin hub (stub)",
    description="Placeholder hub for the future optional sync endpoint. "
    "Only GET /health exists; sync ingest is not implemented yet.",
)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "tamwin-hub-stub"}
