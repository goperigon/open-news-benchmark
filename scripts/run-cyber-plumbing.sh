#!/usr/bin/env bash
# Cyber-breach plumbing (~30m wall): wiring, polls, MCP allowlist, and report — not headline metrics.
# Override for a faster local check (one discovery round, ~10–15m + poll latency):
#   COLLECTION_MS=300000 TRACKING_MS=120000 ./scripts/run-cyber-plumbing.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
STAMP="$(date +%Y%m%d-%H%M%S)"
RUN_ID="cyber-plumbing-${STAMP}"
DB="${BENCH_DB:-data/cyber-plumbing-${STAMP}.db}"

DURATION="${COLLECTION_MS:-plumbing}"
TRACKING_MS="${TRACKING_MS:-}"
DISCOVERY_INTERVAL_MS="${DISCOVERY_INTERVAL_MS:-}"

RUN_ARGS=(--run-id "${RUN_ID}" --db "${DB}")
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

echo "[run-cyber-plumbing] run-id=${RUN_ID} db=${DB}"
bun run bench cyber run "${RUN_ARGS[@]}"
bun run bench cyber verify-plumbing --run-id "${RUN_ID}" --db "${DB}"
bun run bench cyber report --run-id "${RUN_ID}" --db "${DB}" --publish
echo "[run-cyber-plumbing] done ${RUN_ID}"
