#!/usr/bin/env bash
# Event-bench smoke (~2h): quick preset (1h collection + 1h tracking, 5 incident target).
# Usage: scripts/run-event-smoke.sh <type-slug>
set -euo pipefail
SLUG="${1:?usage: run-event-smoke.sh <type-slug> (e.g. funding-rounds, cyber-breach)}"
shift || true
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
STAMP="$(date +%Y%m%d-%H%M%S)"
RUN_ID="${SLUG}-smoke-${STAMP}"
DB="${BENCH_DB:-data/${SLUG}-smoke-${STAMP}.db}"

echo "[run-event-smoke] type=${SLUG} run-id=${RUN_ID} db=${DB}"
bun run bench event run --type "${SLUG}" --duration quick --run-id "${RUN_ID}" --db "${DB}"
bun run bench event verify-smoke --type "${SLUG}" --run-id "${RUN_ID}" --db "${DB}"
bun run bench event report --type "${SLUG}" --run-id "${RUN_ID}" --db "${DB}" --publish
echo "[run-event-smoke] done ${RUN_ID}"
