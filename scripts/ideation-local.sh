#!/usr/bin/env bash
# Try Ideation (ie.napkin.ideation, docs/contracts/ideation.md) on your own machine: the same local stack as
# scripts/territories-local.sh (the middleware Ideation runs in, the web host, the shell, the Production Tool and the Deck
# engine, with Claude through scripts/model-local on your own Claude Code login). Read that script's header for what runs,
# what costs money and how to stop it; every TERRITORIES_* setting there works here too.
#
#   scripts/ideation-local.sh
#   TERRITORIES_REBUILD=1 scripts/ideation-local.sh     # rebuild the apps and the shell first (after changing the template)
#
# Open http://127.0.0.1:8399/, sign in as dev@napkin, open a client, then Ideation -> + New board (a board may start
# empty), or make a brief or research and Continue in -> Ideation. Data and logs: $TERRITORIES_LOCAL_DIR (default
# .ideation-local, apart from Territories' .territories-local).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export LOCAL_TOOL=Ideation
export TERRITORIES_LOCAL_DIR="${TERRITORIES_LOCAL_DIR:-$ROOT/.ideation-local}"
exec "$ROOT/scripts/territories-local.sh" "$@"
