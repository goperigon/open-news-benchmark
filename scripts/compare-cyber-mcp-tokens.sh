#!/usr/bin/env bash
# Compare per-poll MCP token pressure between two cyber runs (same SQL for both arms).
# Usage: ./scripts/compare-cyber-mcp-tokens.sh <run_id> [db_path]
# Example after smoke: ./scripts/compare-cyber-mcp-tokens.sh cyber-smoke-20261103-120000
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUN_ID="${1:?run_id required}"
DB="${2:-${BENCH_DB:-data/benchmark.db}}"
SQL="
WITH per_poll AS (
  SELECT participant_id, polled_at,
    max(coalesce(json_extract(payload_json,'\$.mcp.tokenPressureAtEnd'), 0)) pressure,
    max(coalesce(json_extract(payload_json,'\$.mcp.toolCallsUsed'), 0)) tools,
    json_extract(payload_json,'\$.mcp.budgetExhaustedReason') reason
  FROM cyber_claims
  WHERE run_id='${RUN_ID}' AND status='ran' AND participant_id LIKE '%_perigon_mcp'
  GROUP BY participant_id, polled_at
)
SELECT participant_id,
  count(*) polls,
  round(avg(pressure)) avg_pressure,
  max(pressure) max_pressure,
  round(avg(tools),1) avg_tools,
  sum(case when reason is not null then 1 else 0 end) budget_hits
FROM per_poll
GROUP BY participant_id;
"
echo "[compare-cyber-mcp-tokens] run=${RUN_ID} db=${DB}"
sqlite3 -readonly "${ROOT}/${DB}" "${SQL}"
echo "[compare-cyber-mcp-tokens] baseline reference (Nov 2 smoke, pre cost caps): openai_perigon_mcp ~612k avg input/poll; target under ~350k after caps"
