# Open News Benchmark

Reproducible, open measurements of how quickly **news data APIs** index stories from a pre-registered panel of publishers (**latency** / **coverage**), and how **Perigon Monitors** compare to **general-purpose LLMs** (web search, Perigon MCP, and RSS) on live event detection (**event-bench**).

The **latency** suite compares news data API adapters only. **Event-bench** and **cyber-breach** compare monitor-driven incident detection to LLM baselines on frozen prompts and shared methodology.

## Quickstart (< 10 minutes)

```bash
git clone https://github.com/goperigon/open-news-benchmark.git
cd open-news-benchmark
cp .env.example .env
# Optional: PERIGON_API_KEY and competitor BYOK keys (Google News RSS needs no key)

bun install
bun run bench doctor --skip-probe

# 2h smoke run
bun run bench run --duration quick
bun run bench report --run-id <uuid-from-log> --publish
```

For a full run (1,000 articles plus a 2-hour coverage window, typically ~5h wall time):

```bash
./scripts/run-latency.sh
```

For a ~90-minute query sanity check before a full run, use `./scripts/run-smoke.sh`.

### Cyber-breach suite (Monitors vs LLMs)

Answers: **“Why don’t I just use ChatGPT for this?”** — same live task, frozen prompts, monitor events as the incident list.

```bash
bun run bench cyber run --duration quick
bun run bench cyber report --run-id <id> --publish
```

Plumbing (~30m wiring): `./scripts/run-cyber-plumbing.sh`. Smoke (~2h, MCP lineup + `verify-smoke`): `./scripts/run-cyber-smoke.sh`. Full: `./scripts/run-cyber.sh`. Methodology: [suites/cyber-breach/METHODOLOGY.md](suites/cyber-breach/METHODOLOGY.md). Failure modes: [suites/cyber-breach/SMOKE-FAILURES.md](suites/cyber-breach/SMOKE-FAILURES.md).

### Event-bench series (`bench event --type <slug>`)

Plug-and-play event types under `suites/event-bench/types/`. Each type uses plumbing / smoke / full scripts at repo root:

| Type | Plumbing | Smoke | Full |
| ---- | -------- | ----- | ---- |
| **funding-rounds** | `./run-funding-rounds-plumbing.sh` | `./run-funding-rounds-smoke.sh` | `./run-funding-rounds.sh` |
| **ma-deals** | `./run-ma-deals-plumbing.sh` | `./run-ma-deals-smoke.sh` | `./run-ma-deals.sh` |
| **product-recalls** | `./run-product-recalls-plumbing.sh` | `./run-product-recalls-smoke.sh` | `./run-product-recalls.sh` |
| **exec-departures** | `./run-exec-departures-plumbing.sh` | `./run-exec-departures-smoke.sh` | `./run-exec-departures.sh` |
| **cyber-breach** (event type) | `./run-cyber-breach-plumbing.sh` | `./run-cyber-breach-smoke.sh` | `./run-cyber-breach.sh` |

Stratified precision, pooled-union recall, and F1: `./scripts/run-event-precision.sh <slug> --run-id <id> --db data/<id>.db`

Methodology: [suites/event-bench/METHODOLOGY.md](suites/event-bench/METHODOLOGY.md). New types add matching `run-<slug>-*.sh` wrappers around `scripts/run-event-*.sh`.

Results land in `results/latest.json` (schema in `src/schema/results.ts`).

## Commands

| Command | Purpose |
| ------- | ------- |
| `bench doctor` | List adapters, keys, optional live probe |
| `bench doctor --skip-probe` | Key check only (CI-friendly) |
| `bench panel-check [--apply]` | Verify panel feeds and sitemaps |
| `bench run` | Latency run (default 7-day collection ceiling) |
| `bench run --duration quick` | 2-hour latency smoke |
| `bench report --run-id <id> --publish` | Build summary JSON |
| `bench export --run-id <id>` | Raw CSV export |
| `bench audit-misses --run-id <id> --provider <id>` | Sample never-found articles for manual review |
| `bench db merge-run --from-db <path> --run-id <id>` | Copy a run between databases |
| `bench cyber run` | Cyber-breach live detection run (`--duration plumbing` for ~30m wiring preset) |
| `bench cyber verify-plumbing` | Assert configured participants polled and MCP wiring looks sane |
| `bench cyber report --run-id <id> --publish` | Cyber-breach summary + comparison card |
| `bench cyber adjudicate export\|import` | Blind review CSV for claims |
| `bench cyber extract-test` | Common-article enrichment test |
| `bench event run --type <slug>` | Event-bench live detection (`--duration plumbing` for wiring preset) |
| `bench event report --type <slug> --run-id <id> --publish` | Event-bench summary JSON |
| `bench event precision run --type <slug> --run-id <id>` | Sample and grade claim precision (or use `./scripts/run-event-precision.sh`) |

## Methodology

Read [METHODOLOGY.md](METHODOLOGY.md) and the latency suite doc: [suites/latency/METHODOLOGY.md](suites/latency/METHODOLOGY.md).

## Hosting a continuous run

See [deploy/README.md](deploy/README.md).

## Submit your run

Third parties can reproduce and share results. See [docs/SUBMIT_YOUR_RUN.md](docs/SUBMIT_YOUR_RUN.md).

## License

MIT — see [LICENSE](LICENSE).
