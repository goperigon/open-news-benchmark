#!/usr/bin/env bash
# Consolidated precision pipeline: sample (if needed) -> dual-LLM grade -> precision/pooled-recall report -> publish.
# Usage: scripts/run-event-precision.sh <type-slug> [--run-id <id>] [--db <path>] [--concurrency <n>] [--per-stratum <n>] [--limit <n>] [--resample] [--no-publish]
#
# With no --run-id/--db, picks the newest full run data/<slug>-*.db (skipping plumbing/smoke) and uses its basename as run-id.
set -euo pipefail
SLUG="${1:?usage: run-event-precision.sh <type-slug> (e.g. funding-rounds, product-recalls, cyber-breach)}"
shift || true
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

RUN_ID=""
DB=""
CONCURRENCY="${CONCURRENCY:-4}"
PER_STRATUM=""
LIMIT=""
RESAMPLE=false
PUBLISH=true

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
    --concurrency)
      CONCURRENCY="${2:?--concurrency requires value}"
      shift 2
      ;;
    --per-stratum)
      PER_STRATUM="${2:?--per-stratum requires value}"
      shift 2
      ;;
    --limit)
      LIMIT="${2:?--limit requires value}"
      shift 2
      ;;
    --resample)
      RESAMPLE=true
      shift
      ;;
    --no-publish)
      PUBLISH=false
      shift
      ;;
    *)
      echo "[run-event-precision] unknown arg: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${DB}" ]]; then
  DB="$(ls -t data/"${SLUG}"*.db 2>/dev/null | grep -Ev -- '-(plumbing|smoke)-' | head -1 || true)"
  if [[ -z "${DB}" ]]; then
    DB="$(ls -t data/"${SLUG}"*.db 2>/dev/null | head -1 || true)"
  fi
  if [[ -z "${DB}" ]]; then
    echo "[run-event-precision] no data/${SLUG}*.db found (pass --db <path>)" >&2
    exit 1
  fi
fi

if [[ -z "${RUN_ID}" ]]; then
  RUN_ID="$(basename "${DB}" .db)"
fi

PRECISION_ARGS=(event precision run --type "${SLUG}" --run-id "${RUN_ID}" --db "${DB}" --concurrency "${CONCURRENCY}")
if [[ -n "${PER_STRATUM}" ]]; then
  PRECISION_ARGS+=(--per-stratum "${PER_STRATUM}")
fi
if [[ -n "${LIMIT}" ]]; then
  PRECISION_ARGS+=(--limit "${LIMIT}")
fi
if [[ "${RESAMPLE}" == true ]]; then
  PRECISION_ARGS+=(--resample)
fi

echo "[run-event-precision] type=${SLUG} run-id=${RUN_ID} db=${DB}"
bun run bench "${PRECISION_ARGS[@]}"

if [[ "${PUBLISH}" == true ]]; then
  bun run bench event report --type "${SLUG}" --run-id "${RUN_ID}" --db "${DB}" --publish
fi

echo "[run-event-precision] done ${RUN_ID}"
