#!/usr/bin/env bash
# Drain-only: stop collection (if needed) and run discovery tracking window on an existing run DB.
# Usage: scripts/run-event-drain.sh <type-slug> [--run-id <id>] [--db <path>] [--tracking-ms <ms>] [--report] [--publish]
#
# With no --run-id/--db, picks the newest data/<slug>*.db (by mtime) and uses its basename as run-id.
set -euo pipefail
SLUG="${1:?usage: run-event-drain.sh <type-slug> (e.g. funding-rounds)}"
shift || true
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

RUN_ID=""
DB=""
REPORT=false
PUBLISH=false
TRACKING_MS=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --run-id)
      RUN_ID="${2:?--run-id requires value}"
      shift 2
      ;;
    --db)
      DB="${2:?--db requires value}"
      shift 2
      ;;
    --tracking-ms)
      TRACKING_MS="${2:?--tracking-ms requires value}"
      shift 2
      ;;
    --report)
      REPORT=true
      shift
      ;;
    --publish)
      REPORT=true
      PUBLISH=true
      shift
      ;;
    *)
      echo "[run-event-drain] unknown arg: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${DB}" ]]; then
  DB="$(ls -t data/"${SLUG}"*.db 2>/dev/null | head -1 || true)"
  if [[ -z "${DB}" ]]; then
    echo "[run-event-drain] no data/${SLUG}*.db found" >&2
    exit 1
  fi
fi

if [[ -z "${RUN_ID}" ]]; then
  RUN_ID="$(basename "${DB}" .db)"
fi

echo "[run-event-drain] slug=${SLUG} run-id=${RUN_ID} db=${DB}"
echo "[run-event-drain] Stop the live bench event run process first (Ctrl+C) so only this drain writes the DB."

DRAIN_ARGS=(event drain --type "${SLUG}" --run-id "${RUN_ID}" --db "${DB}")
if [[ -n "${TRACKING_MS}" ]]; then
  DRAIN_ARGS+=(--tracking-ms "${TRACKING_MS}")
fi
if [[ "${REPORT}" == true ]]; then
  DRAIN_ARGS+=(--report)
fi
if [[ "${PUBLISH}" == true ]]; then
  DRAIN_ARGS+=(--publish)
fi

bun run bench "${DRAIN_ARGS[@]}"
echo "[run-event-drain] done ${RUN_ID}"