# server/ — FastAPI hub stub

**This is a stub, not a sync hub.** It exists so the repo layout and
`docker compose` wiring are real today; the actual hub (spec M-5) is a
later milestone.

## What exists

- `GET /health` → `{"status": "ok", "service": "tamwin-hub-stub"}`
- Nothing else. No sync ingest, no database, no auth.

## Honest limits

- **No auth or security claims.** Do not expose this stub beyond a local
  machine; there is no authentication, transport security, or hardening.
- Sync ingest (anti-entropy event exchange from the week-1 sync spike) is
  **not implemented** here yet — the spike in `spikes/week1-sync/` is a
  Python harness, not this server.
- The web app does not call this server at all in the current scaffold.

## Run it

Locally (Python 3.12+):

```bash
pip install -r server/requirements.txt
uvicorn main:app --app-dir server --port 8000
# then: curl http://localhost:8000/health
```

Or via Docker from the repo root:

```bash
docker compose up
# web on http://localhost:3000, this stub on http://localhost:8000/health
```
