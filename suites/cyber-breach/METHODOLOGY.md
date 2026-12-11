# Cyber-breach suite — live incident detection vs general-purpose LLMs

## Question

Prospects ask: **“Why don’t I just use ChatGPT for this?”** This suite measures whether a **user-configured Perigon Monitor** detects verified cyber incidents faster and with richer impact detail than **general-purpose LLMs with web search**, **the same models with Perigon MCP**, and Google News RSS.

## Participants

| ID | Role |
| --- | --- |
| `perigon_monitor` | Flagship: benchmark-owned **Global Cyber Breach Reports** monitor ([perigon-monitor.json](perigon-monitor.json)) |
| `google_news_rss` | Free baseline: fixed RSS query |
| `openai_websearch` | OpenAI `gpt-5.5-2026-04-23` + native web search; harness sets **`reasoning.effort: low`** (override via `OPENAI_CYBER_REASONING_EFFORT`) |
| `openai_perigon_mcp` | Same OpenAI model + harness-run Perigon MCP (news search tools only; no monitor or signal tools) |
| `anthropic_websearch` | `claude-sonnet-5-5` + native web search (no extended-thinking block) |
| `anthropic_perigon_mcp` | Same Claude model + harness-run Perigon MCP (news search tools only) |
| `gemini_grounded` | `gemini-2.5-pro` + Google Search grounding |

**Model tier:** defaults are **current flagship / “what you’d pick in the product UI”** peers — not budget SKUs. Haiku, Flash, and older 4.x lines are valid **cost ablations** via env overrides but are not the official series defaults (down-tiering Anthropic/Google while OpenAI runs GPT‑5.5 would read as an unfair comparison). **Run cost control** for OpenAI is **`reasoning.effort: low`**, not a weaker cross-vendor model mix.

Override any default with `OPENAI_CYBER_MODEL`, `ANTHROPIC_CYBER_MODEL`, or `GEMINI_CYBER_MODEL` in `.env`. Results from before **2026-11-02** (model parity, parallel rounds, retroactive matching, rolling lookback) are a **separate series** and must not be pooled with later runs.

Runs from **2026-11-04** onward with Tier 1 **cost controls** in [`config.json`](config.json) (`config_hash` in results JSON) form a **cost-controlled official series**. Pool only runs with matching `config_hash`, prompt registry, and published `costControls` snapshot. Do not compare pre-control runs to the cost-controlled series without relabeling.

## Cost controls (official series)

Symmetric harness caps (same for both MCP arms; same search-budget task text for all LLMs via [`prompt.md`](prompt.md)):

| Config field | Purpose |
| --- | --- |
| `mcpMaxToolCallsPerPoll` | Max Perigon MCP tool calls per discovery poll |
| `mcpMaxToolResultChars` | Max characters returned to the model per tool result (after JSON slimming) |
| `mcpMaxPollMs` | Wall-clock cap per MCP poll |
| `mcpMaxTokenPressurePerPoll` | Cumulative input-side token pressure per MCP poll (input + Anthropic cache read/create) |
| `anthropicWebSearchMaxUses` | Anthropic native web search uses per poll |
| `anthropicMaxOutputTokens` | Anthropic max output tokens (web + MCP) |
| `webSearchMaxUsesHint` | Documented search budget in shared task text (OpenAI/Gemini honor via prompt) |

Per-poll MCP payloads record `tokenPressureAtEnd` and `budgetExhaustedReason` (`tool_calls` \| `poll_ms` \| `token_pressure`). There is **no** run-level token abort (fairness: every arm completes the schedule).

LLMs are labeled **general-purpose LLMs with web search**, not monitoring products.

## Ground truth

- **The incident list is the benchmark monitor's events** during the run. A headline that contains "breach" or "ransomware" is not an incident. Panel RSS is still polled, and it does not create incidents.
- **Time zero** = the earliest publication time on the event's cited articles. If an event has no article time, the discovery date is used, then the poll time.
- **The monitor is the definition of the set.** Its recall is not a result. Coverage is the share of those events that another participant also caught during the run.
- A claim matches an event when a citation URL is the same article, after URL normalization. Otherwise it matches when the organization names overlap, or the claim text names the organization, and the claim falls inside `incidentClusterWindowMs` of time zero. One reply can match every event it cites or names.
- LLM replies are ingested as returned. A JSON object is used when the reply contains one. A prose answer is still a completed poll: the harness keeps the text and the citation URLs on the provider payload (search annotations, grounding chunks, and links written in the answer). Failing to return JSON is not a miss.
- Claims that match no monitor event are stored and do not become incidents.
- **Unit = monitor event.** Speed buckets (15m, 1h, 4h) are measured from time zero. A later catch still counts as caught.

## Same task

- Shared definition and output shape: [prompt.md](prompt.md), [incident-schema.json](incident-schema.json). Major breaches/leaks with named victims.
- The frozen monitor query uses the benchmark keyword set and `excludeLabel: Low`, with **no language filter** and translation search on, so non-English reports can enter the same way the panel does.
- **Discovery poll:** every **15 minutes** for all participants (`discoveryPollIntervalMs` = 900000; plumbing may override). Each round, all arms **poll in parallel** and share one **round timestamp** (fair same-round speed ties). Ingestion order is fixed (monitor first, then registry order). LLM arms get a **rolling 4h lookback** in prompts; the monitor and RSS use incremental lookback. A find is timed at the poll that returned it, so timing resolution equals the poll interval (±15 minutes).
- **Retroactive matching:** when the monitor creates an incident, earlier unmatched claims from other arms are re-checked with the same matcher rules and credited at the **original poll time** if they match.
- **Tracking window:** 4 hours per incident (`trackingWindowMs` in [config.json](config.json)); smoke uses 1 hour.
- Monitor events are **read on the poll schedule**, not credited at raw push time (raw timestamps disclosed separately).

## Metrics (primary first)

1. **Coverage within window** — share of verified incidents found before tracking ends.
2. **Differential** — monitor incident count minus the number another participant caught. Reported as a statement (`Perigon Monitors found N more than …`). The monitor defined the set, so this is the size of that gap. A participant that did not complete a poll is left undefined, and is not counted as having caught zero.
3. **Speed** — found within 15m, 1h, 4h; **first-found share between pairs** (lower discovery round wins; same round = tie; monitor included).
4. **Enrichment (correctness-graded)** — organizations (including vendor/downstream roles when schema supports it), people affected, data types, countries.
5. **Precision** — unsupported or **false** claims per 100 **adjudicated** claims (`supported` | `unsupported` | `false`). Null when nothing was adjudicated. Export is **blind** (no participant column); a separate key CSV maps claim IDs for unblinding.
6. **In-run breakdown** — headline metrics use all scored incidents (including backlog before `run.started_at`). Published JSON also includes `inRunIncidentCount`, `preRunIncidentCount`, and per-provider `inRunMetrics` on incidents whose time zero is on or after run start.
7. **Common-article extraction** — same URLs given to every system; extraction accuracy only (`bench cyber extract-test`).
8. **Cost and latency** — reported separately.

## Fairness

- Pre-register panel, prompts, monitor config, and windows; publish hashes in results JSON.
- LLM prompts: tuning period documented in [prompts/README.md](prompts/README.md); frozen before official series.
- Blind adjudication CSV (+ key file): `bench cyber adjudicate export|import`.
- Publish raw claims, citations, and adjudications.

## Collection vs drain

1. **Collection** — panel RSS/sitemap polling and discovery rounds run until **100** verified monitor incidents (`targetIncidentCount`) are recorded **or** the collection time ceiling (`--duration` / `COLLECTION_MS`) is reached. Only `perigon_monitor` creates scored incidents; creation stops at the target (after the current discovery round finishes when the target is hit mid-round).
2. **Drain** — discovery keeps polling every participant for **`trackingWindowMs`** (4h on full runs) after collection stops so late finds within the scoring window from incident time zero are still observed. Panel ground-truth polling stops when collection stops.
3. **Wall time (full series)** — expect roughly *time to reach 100 incidents* + *4h drain*, not the multi-day `COLLECTION_MS` ceiling unless the monitor is slow. Published JSON includes `targetIncidentCount`, `scoredIncidentCount`, `collectionStoppedAt`, and `collectionStopReason` (`target_reached` | `time_ceiling`).
4. **Statistics** — headline comparisons assume **N = 100** when `collectionStopReason` is `target_reached`; otherwise report the actual `scoredIncidentCount` as an incomplete series.

Coverage and speed buckets still use `time_to_find_ms` relative to incident time zero and the configured `trackingWindowMs` (see metrics in [config.json](config.json)).

## Run modes

- **Plumbing (~30m):** `./scripts/run-cyber-plumbing.sh` — harness wiring: every configured participant polls, MCP allowlist, report JSON. Not for headline comparisons.
- **Smoke (~2h):** `./scripts/run-cyber-smoke.sh` — quick preset (5 incident target, 1h collection + 1h tracking/drain), **current lineup including ChatGPT/Claude + Perigon MCP** (no `perigon_search`). Runs `bench cyber verify-smoke` before publish. See [SMOKE-FAILURES.md](SMOKE-FAILURES.md).
- **Full:** `./scripts/run-cyber.sh` — collect until `targetIncidentCount` (default 100), then drain for the tracking window.

## Monitor lifecycle

1. Create or verify monitor config in [perigon-monitor.json](perigon-monitor.json).
2. Set `PERIGON_MONITOR_ID` and activate the monitor in Perigon before production runs.
3. Freeze config; do not edit mid-series.
