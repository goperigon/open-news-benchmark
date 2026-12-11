#!/usr/bin/env bash
exec "$(cd "$(dirname "$0")" && pwd)/scripts/run-event-smoke.sh" exec-departures "$@"
