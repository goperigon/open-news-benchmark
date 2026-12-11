#!/usr/bin/env bash
exec "$(cd "$(dirname "$0")" && pwd)/scripts/run-event-drain.sh" exec-departures "$@"
