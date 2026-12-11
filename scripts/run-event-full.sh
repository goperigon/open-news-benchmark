#!/usr/bin/env bash
# Full event-bench run: collect until target incidents (100), then tracking drain.
# COLLECTION_MS is a ceiling when the monitor is slow.
# Usage: scripts/run-event-full.sh <type-slug>
set -euo pipefail
SLUG="${1:?usage: run-event-full.sh <type-slug> (e.g. funding-rounds, cyber-breach)}"
shift || true
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
STAMP="$(date +%Y%m%d-%H%M%S)"
RUN_ID="${SLUG}-${STAMP}"
DB="${BENCH_DB:-data/${SLUG}-${STAMP}.db}"
COLLECTION_MS="${COLLECTION_MS:-default}"

echo "[run-event-full] type=${SLUG} run-id=${RUN_ID} db=${DB} duration=${COLLECTION_MS}"
bun run bench event run --type "${SLUG}" --duration "${COLLECTION_MS}" --run-id "${RUN_ID}" --db "${DB}"
bun run bench event report --type "${SLUG}" --run-id "${RUN_ID}" --db "${DB}" --publish
echo "[run-event-full] done ${RUN_ID}"
