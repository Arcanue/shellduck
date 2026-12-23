#!/usr/bin/env sh
# One command to SEE the app: run it in an impersonated terminal, then print the screen and write a
# text dump, HTML, PNG and stats. All options: scripts/harness/run.sh --help (or README.md).
#
#   scripts/harness/run.sh --keys "wait 1s; key right; wait 500ms" -- node dist/cli.js snake
exec node "$(dirname "$0")/run.mjs" "$@"
