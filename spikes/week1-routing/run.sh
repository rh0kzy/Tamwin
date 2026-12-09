#!/usr/bin/env bash
# One-command runner for the Tamwin week-1 routing spike.
#   bash spikes/week1-routing/run.sh        (from repo root)
#   ./run.sh                                (from this folder)
# Extra args pass through to src/plan.py (e.g. --prep, --time-limit 10).
set -euo pipefail
cd "$(dirname "$0")"

PY="${PYTHON:-}"
if [ -z "$PY" ]; then
  if command -v python3.11 >/dev/null 2>&1; then
    PY=python3.11
  elif command -v python3 >/dev/null 2>&1; then
    PY=python3
  else
    echo "error: no python3 found (need Python 3.11; see README prerequisites)" >&2
    exit 2
  fi
fi

if [ ! -x .venv/bin/python ]; then
  echo "[run] creating venv with $PY ..."
  "$PY" -m venv .venv
  .venv/bin/pip install --quiet --upgrade pip
  .venv/bin/pip install --quiet -r requirements.txt
fi

if ! command -v osmium >/dev/null 2>&1 && [ ! -x data/tools/osmium ] && [ -z "${TAMWIN_OSMIUM:-}" ]; then
  echo "[run] WARNING: osmium-tool binary not found (looked on PATH, data/tools/osmium, \$TAMWIN_OSMIUM)."
  echo "[run] Falling back to the slow pyosmium path. See README 'Prerequisites' for a fast install."
fi

exec .venv/bin/python src/plan.py "$@"
