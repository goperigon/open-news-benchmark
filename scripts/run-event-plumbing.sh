#!/usr/bin/env bash
# Event-bench plumbing (~20m collection + tracking drain): wiring, polls, MCP allowlist, report.
# Usage: scripts/run-event-plumbing.sh <type-slug>
# Faster local check: COLLECTION_MS=300000 TRACKING_MS=120000 scripts/run-event-plumbing.sh funding-rounds
set -euo pipefail
SLUG="${1:?usage: run-event-plumbing.sh <type-slug> (e.g. funding-rounds, cyber-breach)}"
shift || true
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
STAMP="$(date +%Y%m%d-%H%M%S)"
RUN_ID="${SLUG}-plumbing-${STAMP}"
DB="${BENCH_DB:-data/${SLUG}-plumbing-${STAMP}.db}"

DURATION="${COLLECTION_MS:-plumbing}"
TRACKING_MS="${TRACKING_MS:-}"
DISCOVERY_INTERVAL_MS="${DISCOVERY_INTERVAL_MS:-}"

RUN_ARGS=(--type "${SLUG}" --run-id "${RUN_ID}" --db "${DB}")
if [[ "${DURATION}" == "plumbing" ]]; then
  RUN_ARGS=(--duration plumbing "${RUN_ARGS[@]}")
else
  RUN_ARGS=(--duration "${DURATION}" "${RUN_ARGS[@]}")
fi
if [[ -n "${TRACKING_MS}" ]]; then
  RUN_ARGS=(--tracking-ms "${TRACKING_MS}" "${RUN_ARGS[@]}")
fi
if [[ -n "${DISCOVERY_INTERVAL_MS}" ]]; then
  RUN_ARGS=(--discovery-interval-ms "${DISCOVERY_INTERVAL_MS}" "${RUN_ARGS[@]}")
fi

echo "[run-event-plumbing] type=${SLUG} run-id=${RUN_ID} db=${DB}"
bun run bench event run "${RUN_ARGS[@]}"
bun run bench event verify-plumbing --type "${SLUG}" --run-id "${RUN_ID}" --db "${DB}"
bun run bench event report --type "${SLUG}" --run-id "${RUN_ID}" --db "${DB}" --publish
echo "[run-event-plumbing] done ${RUN_ID}"
