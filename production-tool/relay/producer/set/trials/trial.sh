#!/usr/bin/env bash
# The paid command-line trials of a set run (features/producer-run-host.clan, test_plan "PR 1, paid"). A person runs
# them, logged in to AWS: Claude on Bedrock eu-west-1 through eu.anthropic.claude-opus-5-5 only, priced at the list
# price + 10 %. Made-up sources only (this folder); never client material. Each cap is held before every call, so no
# call can pass it. At most $16 in all: trial 0 $1, trial 1 $5, trial 2 $10 (only after trial 1 passes).
#
#   aws sso login --profile napkin
#   production-tool/relay/producer/set/trials/trial.sh 0      # the needs step only, cap $1
#   production-tool/relay/producer/set/trials/trial.sh 1      # a small stand, all steps, cap $5
#   production-tool/relay/producer/set/trials/trial.sh 2      # an outdoor site with a drawing, cap $10
#
# A run stops to wait for the person (the list of needs to approve, a question). Then:
#   cd production-tool/relay && uv run python -m producer show <folder>                  # what it did, what it cost
#   cd production-tool/relay && uv run python -m producer answer <folder> <key> --yes    # or --no --text "why"
#   production-tool/relay/producer/set/trials/trial.sh <n>                               # carries on, same caps
# Trial 0 ends at that first approval: it measures the reading alone.
set -euo pipefail
n=${1:?which trial: 0, 1 or 2}
here=$(cd "$(dirname "$0")" && pwd)
relay=$(cd "$here/../../.." && pwd)
out=${TRIAL_OUT:-$HOME/producer-trials}
case "$n" in
  0) name=stand; caps=(--usd 1 --minutes 15 --turns 40 --calls 120) ;;
  1) name=stand; caps=(--usd 5 --minutes 45 --turns 120 --calls 400) ;;
  2) name=site; caps=(--usd 10 --minutes 60 --turns 200 --calls 600) ;;
  *) echo "trial 0, 1 or 2" >&2; exit 2 ;;
esac
folder="$out/trial-$n"
export AWS_PROFILE=${AWS_PROFILE:-napkin} NAPKIN_MODEL_REGION=${NAPKIN_MODEL_REGION:-eu-west-1}
cd "$relay"
first=()
[[ -f "$folder/run.json" ]] || first=(--set "$here/$name.plan.json" --sources "$here/$name")
timer=()
[[ -x /usr/bin/time ]] && timer=(/usr/bin/time -f "peak memory %M KB, %e s")
"${timer[@]}" uv run -q --python 3.12 python -m producer run set "$folder" "${first[@]}" "${caps[@]}"
uv run -q --python 3.12 python -m producer show "$folder" | tail -n 3
