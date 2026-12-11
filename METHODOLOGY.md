# Open News Benchmark — Methodology (repo-wide)

Open News Benchmark measures how quickly **news data providers** surface stories from a pre-registered panel of publishers, and what share of those stories they surface within a fixed window.

## Scope

The **latency** suite compares **news data APIs** (article search). News API adapters for web-search / RAG answer engines remain out of scope for that suite.

The **event-bench** harness (including legacy **cyber-breach**) compares **Perigon Monitor** to **LLM web search**, **LLM + Perigon MCP**, and optional RSS on a shared v2 protocol: **N=50 live** monitor events, **48h** collection ceiling, **15m** discovery, stratified **precision**, **pooled-union recall**, **F1**, and **cost**. See [suites/event-bench/METHODOLOGY.md](suites/event-bench/METHODOLOGY.md) and [suites/cyber-breach/METHODOLOGY.md](suites/cyber-breach/METHODOLOGY.md).

## Principles

1. **Pre-registration.** Source panels, suite configs, and metric definitions are committed before a run series begins.
2. **Bring your own keys (BYOK).** Provider adapters activate when environment variables are set. Missing keys are reported as `skipped_missing_key`, never silently omitted from disclosure.
3. **Transparent requests.** Adapters use plain `fetch`; query shapes are visible in source.
4. **Publication vs indexing.** Time zero is **ground-truth discovery** (first time our poller sees the URL in RSS or news sitemap), not the publisher’s `published_at`.
5. **Separate metrics.** API response time is reported separately from time to index.

## Suites

| Suite ID | Status | Doc |
| -------- | ------ | --- |
| `latency` | Active (headline) | [suites/latency/METHODOLOGY.md](suites/latency/METHODOLOGY.md) |
| `event-bench` | Active (event types) | [suites/event-bench/METHODOLOGY.md](suites/event-bench/METHODOLOGY.md) |
| `cyber-breach` | Active (legacy CLI; also `event:cyber-breach`) | [suites/cyber-breach/METHODOLOGY.md](suites/cyber-breach/METHODOLOGY.md) |

Publish output includes the suites listed in [config/publishable.json](config/publishable.json).

## Legal / publishing

Review competitor terms of service before publishing comparisons. The publish step respects [config/publishable.json](config/publishable.json).

## Citation

If you use this harness in research or marketing, link to the repository and cite the run ID, panel hash, and config hash from `results/latest.json`.
