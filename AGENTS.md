# Agent instructions

## Never delete benchmark data or results

`data/` (raw run databases) and `results/` (results JSON, precision samples, and LLM grades) are gitignored. For any run that hasn't been published yet, they are the only copy. LLM grades cannot be regenerated exactly.

- Never delete, move, or overwrite anything under `data/` or `results/`. That includes `rm`, `git clean -x` / `-X`, and `git stash -u` / `--all`.
- To simulate a clean checkout, for example to reproduce CI, use a temporary worktree: `git worktree add --detach /tmp/onb-clean HEAD`. Run commands there, and remove the worktree when you're done.
- To rebuild a report, copy the run's database into the worktree's `data/` first. `bench event report` writes to the database it is given.

## Publishing a run

A run is published once perigon.io/benchmarks cites it. Its artifacts go in the same commit:

- `results/<run-id>.json`
- `results/precision/<run-id>/`, which holds `report.json`, `grades.jsonl`, `sample.json`, and `units.json`. Event and cyber runs have this folder; latency runs don't.

Both paths are gitignored, so add them explicitly:

```bash
git add -f results/<run-id>.json results/precision/<run-id>/
```

- Commit these files as soon as precision grading finishes, before any other work in the repo.
- Never commit `results/latest.json`, `data/`, or `.env`.
- Before committing, check the files for API keys and local paths.
- The harness SHA cited on the benchmark page must be reachable from `main` on the public `origin` remote.
