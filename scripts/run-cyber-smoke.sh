#!/usr/bin/env bash
# Cyber-smoke (~2h): quick preset (1h collection + 1h tracking, 5 incident target).
# Lineup: monitor, Google News RSS, ChatGPT/Claude web + Perigon MCP, Gemini — no perigon_search.
# Requires OPENAI/ANTHROPIC/GEMINI/PERIGON keys for full verification; see suites/cyber-breach/SMOKE-FAILURES.md.
# Wiring-only: ./scripts/run-cyber-plumbing.sh (~30m).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
STAMP="$(date +%Y%m%d-%H%M%S)"
RUN_ID="cyber-smoke-${STAMP}"
DB="${BENCH_DB:-data/cyber-smoke-${STAMP}.db}"
echo "[run-cyber-smoke] run-id=${RUN_ID} db=${DB}"
bun run bench cyber run --duration quick --run-id "${RUN_ID}" --db "${DB}"
bun run bench cyber verify-smoke --run-id "${RUN_ID}" --db "${DB}"
bun run bench cyber report --run-id "${RUN_ID}" --db "${DB}" --publish
echo "[run-cyber-smoke] done ${RUN_ID}"
