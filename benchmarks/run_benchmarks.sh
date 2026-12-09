#!/usr/bin/env bash
# Tamwin benchmarks — one command, foreground.
#
#   benchmarks/run_benchmarks.sh          # B-1 + B-2 + B-3
#   benchmarks/run_benchmarks.sh b1|b2|b3 # single benchmark
#
# Writes benchmarks/results/b1.json, b2.json, b3.json (regenerated each
# run). Exit code is non-zero if any benchmark fails its assertions.
#
# Dependencies (created once, gitignored):
#   * Python 3.11 venv at benchmarks/.venv with server/requirements.txt
#     + server/requirements-dev.txt (OR-Tools pin lives in
#     server/requirements.txt and server/planner/requirements.txt).
#     Override the interpreter with PYTHON=... (must be 3.11 for the
#     OR-Tools 9.15 wheel; B-2 alone works on newer Pythons).
#   * apps/web node_modules for sql.js (B-3 LedgerStore case) via
#     `npm ci --ignore-scripts` in apps/web if sql.js is missing there.
set -u

cd "$(dirname "$0")/.." || exit 1
BENCH="benchmarks"
RESULTS="$BENCH/results"
mkdir -p "$RESULTS"

PYTHON="${PYTHON:-python3.11}"
VENV="$BENCH/.venv"
PY="$VENV/bin/python"

ensure_python() {
  if [ -x "$PY" ] && "$PY" -c "import ortools" >/dev/null 2>&1; then
    return 0
  fi
  echo ">> creating $VENV ($PYTHON) with server requirements ..."
  "$PYTHON" -m venv "$VENV" || return 1
  "$PY" -m pip install -q --upgrade pip || return 1
  "$PY" -m pip install -q -r server/requirements.txt -r server/requirements-dev.txt || return 1
}

ensure_node_deps() {
  if [ -d apps/web/node_modules/sql.js ]; then
    return 0
  fi
  echo ">> installing apps/web deps (sql.js needed for B-3) ..."
  (cd apps/web && npm ci --ignore-scripts --no-audit --no-fund) || return 1
}

run_b1() {
  echo "=== B-1 planner baseline vs OR-Tools ==="
  "$PY" "$BENCH/b1_planner.py"
}
run_b2() {
  echo "=== B-2 sync scale (1000 ops, 2+5 partitions) ==="
  "$PY" "$BENCH/b2_sync.py"
}
run_b3() {
  echo "=== B-3 ledger replay property ==="
  node "$BENCH/b3_replay.mjs"
}

target="${1:-all}"
status=0
case "$target" in
  b1|b2)
    ensure_python || exit 1
    ;;
  b3)
    ensure_node_deps || exit 1
    ;;
  all)
    ensure_python || exit 1
    ensure_node_deps || exit 1
    ;;
  *)
    echo "usage: benchmarks/run_benchmarks.sh [b1|b2|b3|all]" >&2
    exit 2
    ;;
esac

case "$target" in
  b1) run_b1 || status=1 ;;
  b2) run_b2 || status=1 ;;
  b3) run_b3 || status=1 ;;
  all)
    run_b1 || status=1
    run_b2 || status=1
    run_b3 || status=1
    ;;
esac

echo "---"
ls -l "$RESULTS"/*.json 2>/dev/null || true
if [ "$status" -eq 0 ]; then
  echo "ALL REQUESTED BENCHMARKS PASS"
else
  echo "SOME BENCHMARKS FAILED (see output above)" >&2
fi
exit "$status"
