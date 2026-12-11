# Cyber smoke — common failure modes

Use this when `./scripts/run-cyber-smoke.sh` or `bench cyber verify-smoke` fails, or when numbers look wrong but the run “completed.”

## Harness / lineup

| Risk | What happens | Mitigation |
| --- | --- | --- |
| **Stale DB + new registry** | Re-reporting an old run shows MCP as `skipped_error` with “No polls recorded…” | Only score runs whose DB was produced by the **current** registry. Do not compare runs from an older participant lineup to the current MCP registry without relabeling the series. |
| **`perigon_search` in DB** | Legacy run; ablation arm removed from official lineup | `verify-smoke` fails if `perigon_search` appears in `cyber_polls`. Re-run smoke. |
| **MCP not in registry at run time** | Zero `cyber_polls` rows for MCP ids | Re-run smoke after deploy; confirm `verify-smoke` lists both MCP ids under `ran=`. |
| **Monitor DRAFT / wrong id** | `perigon_monitor` → `skipped_error` | Activate monitor in Perigon; set `PERIGON_MONITOR_ID` to the frozen config uuid. |

## Credentials

| Risk | What happens | Mitigation |
| --- | --- | --- |
| **MCP `requiredEnv` vs fallback** | Doctor may list `PERIGON_MCP_API_KEY` missing while `PERIGON_API_KEY` works | MCP arms use `PERIGON_MCP_API_KEY` or `PERIGON_API_KEY`. Set one explicitly for clarity. |
| **Partial LLM keys** | Optional arms skipped (`skipped_missing_key`); smoke may pass without full comparison | For official smoke, set OpenAI, Anthropic, Gemini, and Perigon keys. `verify-smoke` **requires both MCP arms** when OpenAI + Anthropic + Perigon are set. |
| **Restricted MCP key without news scopes** | Tool calls error or empty results | Use a key with search tools allowed; monitor tools are blocked by harness allowlist regardless. |

## Timing / scheduling

| Risk | What happens | Mitigation |
| --- | --- | --- |
| **Parallel discovery polls** | One round = max arm latency (~1–4 min); all arms share one round timestamp | A round can exceed the 15m interval if an arm is slow; later rounds start late but still run. Watch total wall clock (~2h smoke). |
| **MCP 180s / 10-call budget** | `skipped_error` or truncated final answer if exceeded | Check poll `response_ms` and MCP audit in claims; tune prompts or budget only via harness constants. |
| **Early GT stop at 5 incidents** | Collection loop stops at `quickTargetIncidentCount`; discovery continues until collection + tracking | Expected for quick smoke; monitor incident count may be &lt; 24h feed volume. |

## Scoring / methodology (false “failures”)

| Risk | What happens | Mitigation |
| --- | --- | --- |
| **MCP final-answer-only URLs** | URLs only in tool payloads do not match monitor events | By design; compare MCP to web search on **caught count**, not raw tool richness. |
| **Zero speed buckets** | All `m15`/`m60`/`m240` = 0 | Common in short windows when catches happen outside buckets or after time zero; not a harness bug. |
| **Low LLM coverage** | 1–4 of 24 caught | Smoke validates plumbing, not marketing lift; need full series + adjudication. |
| **Google RSS vs LLM** | RSS often higher than LLMs on keyword overlap | RSS is not “ground truth”; monitor defines the set. |

## Verification commands

```bash
bun run bench cyber verify-smoke --run-id <id> --db data/<id>.db
bun run bench cyber verify-plumbing --run-id <id> --db data/<id>.db   # shorter runs
```

Official smoke script runs `verify-smoke` before publish.
