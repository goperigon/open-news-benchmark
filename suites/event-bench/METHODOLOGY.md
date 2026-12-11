# Event benchmark methodology (series)

This suite runs the same harness for every event type. Only the **event definition** changes: monitor config, participant prompt, source panel, and match keys.

## Fixed harness (`harness.json`)

- 15-minute discovery rounds (`discoveryPollIntervalMs`)
- 4-hour scoring window from time zero (`trackingWindowMs`)
- 72-hour incident cluster window (`incidentClusterWindowMs`)
- Target **50 live** monitor events (`targetIncidentCount`) — counted by `monitor_emitted_at >= run.started_at` (pre-run monitor backlog excluded)
- **48-hour collection ceiling** (`defaultRunDurationMs`) — full runs stop collection at live target count or **48h**, whichever comes first, then the 4h discovery tracking window (manual drain uses the same tracking window after `manual_stop`)
- Symmetric **five tool calls / five web searches per poll** (`mcpMaxToolCallsPerPoll`, `anthropicWebSearchMaxUses`, `webSearchMaxUsesHint`)
- **20 panel sources** per event type (`targetPanelSourceCount`) — approved `panel.json` must list exactly this many RSS/sitemap outlets
- Shared LLM + MCP cost caps

## Per event type (`types/<slug>/`)

| Artifact | Purpose |
| --- | --- |
| `definition.json` | Event scope, monitor template, field roles, match keys, baseline query |
| `perigon-monitor.json` | Frozen benchmark-owned monitor (uuid + hash) |
| `panel.json` | Approved RSS/sitemap panel (20 sources) for the **independent clock** |
| `prompt.md` + `prompts/` | Participant task + provider wrappers |

## Time zero (independent clock)

1. **Monitor time zero** — earliest cited article time on the monitor event (or announcement date).
2. **Panel time zero** — earliest matching panel article in the 72h window before monitor time zero (URL match or headline keyword + org mention).
3. **Effective time zero** = `min(monitor, panel)` when panel is earlier; never later than monitor.

Panel RSS is filtered by `headlineKeywords` from the definition. Apply with `bench event clock --type <slug> --run-id <id>` before report.

## Matching

1. URL overlap (normalized)
2. Definition key fields (org + optional label) — **no org-name-only fallback**
3. Post-run **judge** pass for org-overlap leftovers: `bench event judge --type <slug> --run-id <id>`

## Headline metrics (v2)

**Speed** still uses monitor-emitted incidents (live primary; backlog in `preRunIncidentCount` / `inRunMetrics`).

**Precision** — stratified sample (`matched` / `unmatched`), dual-LLM consensus source verification, Wilson 95% CI on bad-claim rate:

```bash
./scripts/run-event-precision.sh <slug> [--run-id <id>] [--db <path>]
# or individual steps:
bench event precision run|sample|grade|report --type <slug> --run-id <id> [--db <path>]
```

**Pooled-union recall & F1** — cross-arm dedupe (URL + definition keys + graded support) forms a non-circular ground-truth universe; every arm including `perigon_monitor` is scored on recall, precision, F1, speed, and cost.

**Cost** — token/search usage parsed from stored poll payloads (`estimatedUsdTotal`, `estimatedUsdPer24h`, `estimatedUsdPerVerifiedEvent`).

Apply independent clock before report: `bench event clock --type <slug> --run-id <id>`.

## Run scripts (per type slug)

From the repo root (`chmod +x` once if needed):

| Mode | Funding | Cyber breach (event type) |
| --- | --- | --- |
| Plumbing (~20m) | `./run-funding-rounds-plumbing.sh` | `./run-cyber-breach-plumbing.sh` |
| Smoke (~2h) | `./run-funding-rounds-smoke.sh` | `./run-cyber-breach-smoke.sh` |
| Full | `./run-funding-rounds.sh` | `./run-cyber-breach.sh` |

Shared implementation: `scripts/run-event-plumbing.sh <slug>`, `run-event-smoke.sh`, `run-event-full.sh`.  
Faster plumbing: `COLLECTION_MS=300000 TRACKING_MS=120000 ./run-funding-rounds-plumbing.sh`.

Legacy `bench cyber` / `./scripts/run-cyber-*.sh` remain aliases for the same cyber task via `bench cyber`.

## First type

- **Funding:** `types/funding-rounds/` — monitor `Benchmark: US Startup Funding`
- **M&A:** `types/ma-deals/` — monitor `Benchmark: US M&A Deals`
- **Product recalls:** `types/product-recalls/` — monitor `Benchmark: US Product Recalls` (keys: recalling company + official recall number)
- **Executive departures:** `types/exec-departures/` — monitor `Benchmark: US Executive Departures` (CEO/CFO departures at US-listed companies; keys: company + person + role)

Create or refresh benchmark-owned monitors: `bench event monitor create --type <slug> [--activate]`, then `bench event doctor --type <slug>`.

**Drain-only after stopping a long run:** stop the live `bench event run` process, then `./run-<slug>-drain.sh` or `scripts/run-event-drain.sh <slug> [--publish]` (defaults to newest `data/<slug>*.db`). This stamps `manual_stop` on collection if needed and runs the tracking window with discovery only.

For new EVENT types, `dataSchema.schema.eventType` must set `required: true` and `nullable: false` (Perigon API contract). The frozen `perigon-monitor.json` and `configSha256` must stay in sync with `definition.json`.
