#!/usr/bin/env bash
# The CI suites (.github/workflows/ci.yml), run locally, but only the ones the
# change reaches. The pre-push hook runs this over the commits being pushed.
#
#   scripts/check.sh                   changes since the upstream (or origin/main), plus the working tree
#   scripts/check.sh --base <ref>      changes since <ref>
#   scripts/check.sh --range A..B      changes in a commit range (what pre-push passes)
#   scripts/check.sh --all             every suite
#   scripts/check.sh --only rust,wasm  just these suites
#   scripts/check.sh --list            say which suites would run, run nothing
#
# Suites run one after another. `--parallel` (or NAPKIN_CHECK_PARALLEL=1) runs four lanes at once (cargo; the engine; the
# frontend then the Production Tool; the light suites): about 5 minutes faster on a laptop, but the load makes
# timing-sensitive tests fail (measured 2026-12-07: one suite flaked in each of 3 runs). So a suite that fails in
# a parallel run is run again alone; it counts as passed if it passes then, and the report says so. Serial stays the
# default: it is the gate that never flakes.
# Local runs lower the snapshot test's seed count (NAPKIN_SNAPSHOT_SEEDS, default 50 here; CI and `cargo test` run all 500).
# Suites: rust wasm conformance frontend desktop engine middleware mock-backend terraform production-tool image licences
# `deck-flags-on` (ADVISORY, never fails the check) runs the deck suite with DECK_FLAGS=prod, the ten DECK_* flags at their
# production defaults, and prints the failures; it runs only when named (`--only deck-flags-on`, about 9 minutes). The triage is
# engine/deck/tests/FLAGS_ON_TRIAGE.md; it becomes a blocking suite when that list is empty.
# `e2e` (the Playwright smoke in app/e2e against a seeded local stack) runs only when named
# (`--only e2e`): it needs a browser (`cd app && npx playwright install chromium`) and a cold run
# builds the shell and napkin-web first.
# `image` (docker build --target runtime) runs when the Dockerfile, .dockerignore or the parts of
# production-tool the image bundles change, or when named; it needs docker.
# `desktop` (cargo check of app/src-tauri) runs only when that path changes or is named:
# the full .deb bundle stays in CI. `licences` (scripts/licences/check.py) runs its cheap
# scans on any code change and reads the lockfiles only when a manifest or licences/ changed.
#
# The engine suite holds the deck to a stricter bar here than CI can (CI has no LibreOffice):
#   - No silent skips. The deck and visuals runs load engine/pytest_skipguard.py, which prints the skip count per
#     suite and why. DECK_SKIP_GUARD=1 fails the run on any skip whose reason is not on its ALLOW list, and
#     DECK_REQUIRE_SOFFICE=1 fails it at once when LibreOffice or pdftoppm is missing (a render test never skips
#     quietly). Both are set below for local runs; CI sets neither, so its skips are printed, not failed.
#   - The end-to-end deck gate (engine/deck/tests/test_lumen_gate.py): the Lumen demo fixture rendered once with
#     LOOK_V3 off and once on, --images plan from the fixture's picture cache (no network, no spend), each render
#     reused by every assertion: QA 0 errors, every text run at WCAG AA (text on pictures at the 10th percentile,
#     on a text-free render), a sentence said once, no word lost between the looks, the story within the cap,
#     the hole gate reported, no shape past the canvas, and no gate item of the bench checklist regressed against
#     engine/deck/tests/fixtures/lumen_gate/checklist_baseline.json. About 25 s on a laptop.
#   - THE LOCAL PRE-PUSH HOOK IS THE GATE. CI never runs it: its runner has no LibreOffice, pdftoppm or the deck's fonts, so there
#     test_lumen_gate.py skips (printed by the skip guard, not failed). A push that skips the hook (--no-verify) skips the gate.
#   - The render needs, on the machine that pushes: LibreOffice, poppler (pdftoppm, pdffonts) and the deck's static fonts installed
#     once with scripts/install-deck-fonts.sh. Under LOOK_V3 every PDF is checked with pdffonts; a substituted or variable font fails.
set -uo pipefail

root="$(git rev-parse --show-toplevel)"
cd "$root"
# The suites test the CLI's own `next:` hints; a caller's CLAN_NO_HINTS must not reach them.
unset CLAN_NO_HINTS
# Real PDF renders (crates/napkin-host/tests/export_pdf.rs) run here when a browser is installed.
for b in chromium chromium-browser google-chrome-stable google-chrome; do
  command -v "$b" >/dev/null && { export NAPKIN_PDF_RENDER_TESTS=1; break; }
done
ALL=(rust wasm conformance frontend desktop engine middleware mock-backend terraform production-tool image licences)
# Suites that only run when named; never part of --all or of what a change reaches.
OPTIONAL=(e2e deck-flags-on)

base="" range="" only="" list=0 all=0 parallel="${NAPKIN_CHECK_PARALLEL:-0}"
# The randomized snapshot test (crates/napkin-web/tests/snapshots.rs) writes real files: 500 seeds take ~2 minutes
# on a laptop, 50 about 20 s. The full 500 stay in CI. Export NAPKIN_SNAPSHOT_SEEDS=500 to run them all here.
export NAPKIN_SNAPSHOT_SEEDS="${NAPKIN_SNAPSHOT_SEEDS:-50}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base)  base="$2"; shift 2 ;;
    --range) range="$2"; shift 2 ;;
    --only)  only="$2"; shift 2 ;;
    --all)   all=1; shift ;;
    --list)  list=1; shift ;;
    --parallel) parallel=1; shift ;;
    --serial) parallel=0; shift ;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "check.sh: unknown option $1" >&2; exit 2 ;;
  esac
done

# --- which files changed ----------------------------------------------------
changed_files() {
  if [[ -n "$range" ]]; then
    git diff --name-only "$range"
    return
  fi
  if [[ -z "$base" ]]; then
    base="$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null ||
      { git rev-parse -q --verify origin/develop >/dev/null && echo origin/develop; } || echo origin/main)"
  fi
  git diff --name-only "$(git merge-base "$base" HEAD)" HEAD
  git diff --name-only HEAD          # staged and unstaged
  git ls-files --others --exclude-standard
}

declare -A want=()
licence_files=()
if [[ $all -eq 1 ]]; then
  for s in "${ALL[@]}"; do want[$s]=1; done
elif [[ -n "$only" ]]; then
  IFS=',' read -ra picked <<<"$only"
  for s in "${picked[@]}"; do want[$s]=1; done
else
  notes=()
  while IFS= read -r f; do
    [[ -z "$f" ]] && continue
    case "$f" in
      Cargo.toml|Cargo.lock|.cargo/*)
        want[rust]=1; want[wasm]=1; want[conformance]=1 ;;
      spec/*)  # the SDK builds the format's own text into itself
        want[rust]=1; want[wasm]=1; want[conformance]=1 ;;
      crates/clan-sdk/*)
        want[rust]=1; want[wasm]=1; want[conformance]=1; want[frontend]=1 ;;
      crates/clan-cli/*|test-sandbox/*)
        want[rust]=1; want[conformance]=1 ;;
      crates/napkin-host/*|crates/napkin-wasm/*)
        want[rust]=1; want[wasm]=1 ;;
      crates/*)
        want[rust]=1 ;;
      app/src-tauri/*)
        want[desktop]=1 ;;
      app/templates/ideation/*)  # the Ideation schema and fixtures: the engine contract test and the CLI conformance case read them; npm run apps packs them
        want[engine]=1; want[conformance]=1; want[frontend]=1 ;;
      app/src/shell/bridge/*)  # the frame scripts napkin-host compiles in (frame.rs)
        want[frontend]=1; want[rust]=1; want[wasm]=1; want[desktop]=1 ;;
      app/src/shell/agency/*|app/src/shell/agents/*|app/src/shell/nui/tokens.css|app/src/brand/*|app/src/frame/*|app/src/components/medallion*|app/templates/shared/agent-sphere/*)
        # the Production Tool imports these (@napkin/app; features/production-new-ui.clan) and the image bundles them
        want[frontend]=1; want[production-tool]=1; want[image]=1 ;;
      app/*)
        want[frontend]=1 ;;
      engine/*|mock-agent/*)
        want[engine]=1 ;;
      server/*)
        want[middleware]=1 ;;
      mock-backend/*|mock-middleware/*)
        want[mock-backend]=1 ;;
      production-tool/canvas-engine/*)
        # napkin-web's image bundles the canvas engine (Dockerfile, production stage); the Ideation page inlines a slice of it
        want[production-tool]=1; want[image]=1; want[frontend]=1 ;;
      production-tool/web/*|production-tool/clan-store/*|production-tool/contracts/*)
        # napkin-web's image bundles the tool's web app and the canvas engine it imports (Dockerfile, production stage)
        want[production-tool]=1; want[image]=1 ;;
      production-tool/*)
        want[production-tool]=1 ;;
      infra/*)
        want[terraform]=1
        infra_changed=1 ;;
      .github/workflows/deploy.yml)
        want[terraform]=1 ;;  # its paths-ignore lint lives in the terraform suite
      .github/workflows/*)
        notes+=("$f changed: workflows run only on GitHub; consider scripts/check.sh --all") ;;
      Dockerfile|.dockerignore)
        want[image]=1 ;;
      docker-compose.yml|server/Dockerfile)
        notes+=("$f changed: the Deploy workflow builds the images; try 'docker build .' locally") ;;
    esac
    # A second pass, so the first-match routing above is unchanged: what the licence gate reads.
    case "$f" in
      package.json|*/package.json|package-lock.json|*/package-lock.json|\
      Cargo.toml|*/Cargo.toml|Cargo.lock|.cargo/*|pyproject.toml|*/pyproject.toml|uv.lock|*/uv.lock|\
      requirements*.txt|*/requirements*.txt|licences/*|scripts/licences/*|*/build-layer.sh|\
      Dockerfile*|*/Dockerfile*|*.woff2|*.woff|*.ttf|*.otf|patches/*|*/patches/*|\
      *.py|*.ts|*.tsx|*.js|*.mjs|*.jsx|*.html)
        want[licences]=1; licence_files+=("$f") ;;
    esac
  done < <(changed_files | sort -u)
  for n in "${notes[@]}"; do echo "note: $n"; done
  if [[ -n "${infra_changed:-}" ]]; then
    echo "note: infra/ changed. The Deploy workflow only swaps images, so these changes reach AWS"
    echo "      only when a person applies them: plan and apply in infra/envs/<env> BEFORE the"
    echo "      deploy, then verify the running task definition (CLAUDE.md, Infrastructure changes)."
  fi
fi

run_list=()
for s in "${ALL[@]}"; do [[ -n "${want[$s]:-}" ]] && run_list+=("$s"); done
for s in "${!want[@]}"; do
  [[ " ${ALL[*]} ${OPTIONAL[*]} " == *" $s "* ]] || { echo "check.sh: unknown suite '$s' (have: ${ALL[*]} ${OPTIONAL[*]})" >&2; exit 2; }
done
for s in "${OPTIONAL[@]}"; do [[ -n "${want[$s]:-}" ]] && run_list+=("$s"); done

if [[ ${#run_list[@]} -eq 0 ]]; then
  echo "check.sh: nothing in the change reaches a CI suite"
  exit 0
fi
echo "suites: ${run_list[*]}"
[[ $list -eq 1 ]] && exit 0

# --- the suites, as ci.yml runs them -----------------------------------------
CRATES=(-p clan-sdk -p clan-cli -p napkin-host -p napkin-web)
PY_ENGINE_DEPS=(--with numpy --with requests --with httpx --with pypdf --with pdfplumber
                --with python-docx --with PyYAML --with python-dotenv --with pytest
                --with python-pptx --with lxml --with jsonschema --with fonttools)
# Keep identical to the pip line in the ci.yml engine job (two copies on purpose, for now).
# The deck tests importorskip these, so a missing one would skip tests silently; the
# pre-step in suite_engine imports them and fails loudly instead.
PY_DECK_IMPORTS='import pptx, lxml, jsonschema, docx, fontTools'

suite_rust() {
  cargo fmt "${CRATES[@]}" -- --check &&
  cargo clippy -q "${CRATES[@]}" --all-targets &&
  if cargo nextest --version >/dev/null 2>&1; then
    # nextest runs each test binary in parallel; it does not run doctests, so those run on their own.
    cargo nextest run --cargo-quiet "${CRATES[@]}" --all-targets --no-fail-fast &&
    cargo test -q "${CRATES[@]}" --doc
  else
    cargo test -q "${CRATES[@]}" --all-targets
  fi
}
suite_wasm() {
  cargo build -q -p clan-sdk --target wasm32-unknown-unknown &&
  cargo build -q -p napkin-host --no-default-features --target wasm32-unknown-unknown &&
  cargo build -q -p napkin-wasm --target wasm32-unknown-unknown
}
suite_conformance() {
  # The debug build rust already compiled: the harness drives the CLI by its commands, so the profile does not
  # change what it checks (CI still builds and tests the release binary).
  cargo build -q -p clan-cli &&
  node test-sandbox/pipeline/conformance.mjs --clan "$root/target/debug/clan"
}
suite_frontend() {
  # tests/ideation.test.ts bundles the canvas engine's slice from its sources (app/scripts/canvas-engine.mjs): its runtime dependencies.
  ( cd production-tool/canvas-engine && { [[ -f node_modules/rbush/package.json ]] || npm ci --no-audit --no-fund; } ) &&
  ( cd app &&
    { [[ -d node_modules && node_modules/.package-lock.json -nt package-lock.json ]] || npm ci --no-audit --no-fund; } &&
    npm run -s lint && npm test && npm run -s build )
}
suite_desktop() {
  cargo check -q -p clan-app
}
suite_engine() {
  ( cd engine/rag && BRIEF_TESTS_OFFLINE=1 uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" python -m pytest -q -p no:cacheprovider ) &&
  ( cd engine && DECK_SKIP_GUARD=1 uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" --with jsonschema python -m pytest -q -p no:cacheprovider -p pytest_skipguard visuals/tests ) &&
  ( cd engine/agent-server && BRIEF_TESTS_OFFLINE=1 uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" python -m pytest -q -p no:cacheprovider ) &&
  ( cd mock-agent && uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" python -m pytest -q -p no:cacheprovider ) &&
  ( cd engine && BRIEF_TESTS_OFFLINE=1 PYTHONPATH=. uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" python -m pytest -q -p no:cacheprovider territory/tests ) &&
  ( cd engine && uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" python -c "$PY_DECK_IMPORTS" ) &&
  # The deck tests are ~2,800 small LibreOffice renders: 12 minutes in one process, under 3 across 6 workers
  # (same pass/skip counts, measured 2026-12-07). NAPKIN_DECK_WORKERS=0 runs them in one process again.
  local w="${NAPKIN_DECK_WORKERS:-6}" xd=()
  [[ "$w" -gt 0 ]] && xd=(--with pytest-xdist) && w=(-n "$w" --dist loadfile) || w=()
  ( cd engine && PYTHONPATH=. BRIEF_TESTS_OFFLINE=1 DECK_SKIP_GUARD=1 DECK_REQUIRE_SOFFICE=1 uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" "${xd[@]}" python -m pytest -q -p no:cacheprovider -p pytest_skipguard deck/tests "${w[@]}" )
}
# ADVISORY: the deck suite as production runs it (all ten DECK_* flags at their defaults). Always exits 0; read the output.
suite_deck-flags-on() {
  echo "ADVISORY (non-blocking): deck suite with DECK_FLAGS=prod; see engine/deck/tests/FLAGS_ON_TRIAGE.md"
  ( cd engine && DECK_FLAGS=prod PYTHONPATH=. BRIEF_TESTS_OFFLINE=1 uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" python -m pytest -q -p no:cacheprovider -rf deck/tests ) ||
    echo "ADVISORY: flags-on deck suite has failures (not blocking)"
  return 0
}
suite_middleware() {
  ( cd server && uv run -q --python 3.12 pytest -q )
}
suite_mock-backend() {
  ( cd mock-backend && uv run -q --no-project --python 3.12 --with trafilatura python -m unittest discover -s tests )
}
suite_terraform() {
  # Its own data dir: a checkout that has run a real `terraform init` keeps an S3
  # backend in .terraform, and the mocked-provider test must never reach AWS.
  local cache="${XDG_CACHE_HOME:-$HOME/.cache}/napkin-check"
  mkdir -p "$cache/tf-plugins"
  deploy_paths_lint &&
  bash infra/scripts/create-users.sh --self-test &&  # the claim derivation still matches napkin-web's vector
  ( cd infra && terraform fmt -check -recursive ) &&
  for env in staging hackathon; do
    ( cd "infra/envs/$env" && export TF_DATA_DIR="$cache/tfdata-$env" TF_PLUGIN_CACHE_DIR="$cache/tf-plugins" &&
      terraform init -backend=false -input=false >/dev/null &&
      terraform validate && terraform test ) || return 1
  done
}
# deploy.yml must not ignore the parts of production-tool that napkin-web's image bundles
# (features/os-sign-in.clan): a release that changes only the tool has to redeploy staging.
deploy_paths_lint() {
  if grep -nE "^[[:space:]]*-[[:space:]]*'?production-tool/\*\*'?[[:space:]]*$" .github/workflows/deploy.yml; then
    echo "deploy.yml ignores all of production-tool/**; ignore only production-tool/relay/** and production-tool/stitch/**" >&2
    return 1
  fi
}
suite_image() {
  if ! command -v docker >/dev/null; then
    echo "image: docker is not installed; the CI image job builds it" >&2
    return 0
  fi
  docker build -q --target runtime -t napkin-web:check . >/dev/null &&
  docker run --rm --entrypoint test napkin-web:check -f /srv/napkin/production/index.html &&
  docker run --rm --entrypoint test napkin-web:check -f /srv/napkin/seed/deck-maker.app.clan &&
  docker run --rm --entrypoint test napkin-web:check -f /srv/napkin/seed/ideation.app.clan
}
suite_production-tool() {
  # Installs and the CLAN store build first (the web app builds on clan-store/src/wasm and the canvas
  # engine's sources), then every independent part at once: relay, stitch, contracts, clan-store, the
  # canvas engine and the web app (owner, 2026-10-16: one full check, as fast as the slowest part).
  # The timing benches run after, alone, so the parallel load never fails them.
  local d rc=0 p name
  d="$(mktemp -d "${TMPDIR:-/tmp}/napkin-pt.XXXXXX")"
  local install='{ [[ -d node_modules && node_modules/.package-lock.json -nt package-lock.json ]] || npm ci --no-audit --no-fund; }'
  ( cd production-tool/clan-store && eval "$install" && npm run -s build ) &&
  ( cd production-tool/canvas-engine && eval "$install" ) &&
  { [[ ! -f production-tool/web/package.json ]] || ( cd production-tool/web && eval "$install" ); } || return 1
  declare -A pids=()
  ( cd production-tool/relay && uv run -q --python 3.12 pytest -q ) >"$d/relay.log" 2>&1 & pids[relay]=$!
  ( cd production-tool/stitch && uv run -q --python 3.12 pytest -q ) >"$d/stitch.log" 2>&1 & pids[stitch]=$!
  uv run -q --no-project --with jsonschema --with rfc3339-validator python production-tool/contracts/check.py >"$d/contracts.log" 2>&1 & pids[contracts]=$!
  # The CLAN store's tests run against the real `clan` CLI; the canvas engine's are features/canvas-engine.clan's.
  ( cd production-tool/clan-store && npm run -s lint && npm test ) >"$d/clan-store.log" 2>&1 & pids[clan-store]=$!
  ( cd production-tool/canvas-engine && npm run -s lint && npm test -- --testTimeout=20000 ) >"$d/canvas-engine.log" 2>&1 & pids[canvas-engine]=$!
  if [[ -f production-tool/web/package.json ]]; then
    # 20 s per test here, not vitest's 5 s: the hook runs beside builds and agents, and a test that only ran
    # slow on a loaded machine is not a failure (owner, 2026-11-19). CI keeps the default.
    ( cd production-tool/web && npm run -s lint && npm test -- --testTimeout=20000 && npm run -s build:web ) >"$d/web.log" 2>&1 & pids[web]=$!
  fi
  for name in "${!pids[@]}"; do
    p=${pids[$name]}
    if wait "$p"; then echo "   $name: pass"; else echo "   $name: FAIL"; tail -n 30 "$d/$name.log"; rc=1; fi
  done
  [[ $rc -eq 0 ]] || return 1
  # The PR bench on the seed-1 G3 scene (byte, memory and draw-time checks; features/engine-ci.clan), alone.
  # In CI only (owner, 2026-11-19): its draw-time budgets failed pushes on a loaded machine (4.8 ms
  # against 2 ms). CI's canvas-engine job still runs `npm run bench`, bytes and memory included.
  :
  # The e2e specs (production-tool/web/e2e/README.md), alone after the rest: real pointer events on the
  # dev server and its in-browser mock. A system Chromium stands in for Playwright's download when there is one.
  if [[ -f production-tool/web/package.json ]]; then
    if [[ -z "${E2E_CHROMIUM:-}" ]]; then
      for b in chromium chromium-browser google-chrome-stable; do
        command -v "$b" >/dev/null && { export E2E_CHROMIUM="$(command -v "$b")"; break; }
      done
    fi
    # The image editor's perf spec runs in CI only (owner, 2026-11-19): under load it failed pushes that
    # were fine, one in three. CI's job runs `npm run e2e` without E2E_SKIP_PERF.
    ( cd production-tool/web && E2E_SKIP_PERF=1 npm run -s e2e ) || return 1
  fi
  # Quarantined perf budget (web vite.config.ts): reported, never failing the check.
  if [[ -f production-tool/web/package.json ]] && ! ( cd production-tool/web && npm run -s test:perf >"$d/perf.log" 2>&1 ); then
    echo "   web perf budget (quarantined): over budget this run; not failing the check. Log: $d/perf.log"
  fi
}

suite_licences() {
  # The unit tests, then the repo itself (test_repo_tree_passes): on a path-picked run it
  # reads the lockfiles only when one of the changed files is a manifest or licences/.
  if [[ $all -eq 0 && -z "$only" ]]; then
    export NAPKIN_LICENCE_CHANGED="$(printf '%s\n' "${licence_files[@]}")"
  fi
  uv run -q --no-project --python 3.12 --with pytest --with brotli python -m pytest -q -p no:cacheprovider scripts/licences
}

suite_e2e() {
  ( cd app &&
    { [[ -d node_modules && node_modules/.package-lock.json -nt package-lock.json ]] || npm ci --no-audit --no-fund; } &&
    npx playwright test -c e2e/playwright.config.ts )
}

logdir="$(mktemp -d "${TMPDIR:-/tmp}/napkin-check.XXXXXX")"
declare -A result=()
failed=0

# Run one suite; record pass/FAIL and seconds in $logdir/<suite>.result.
run_suite() {
  local s="$1" start=$SECONDS
  if "suite_$s" >"$logdir/$s.log" 2>&1; then
    echo "pass $((SECONDS - start))" >"$logdir/$s.result"
  else
    echo "FAIL $((SECONDS - start))" >"$logdir/$s.result"
  fi
}
run_lane() { local s; for s in "$@"; do run_suite "$s"; done; }

# Lanes: suites in one lane run in order, the lanes run at the same time. The heavy suites (cargo, the engine's deck
# renders, the Production Tool) each get their own; everything light shares the last. cargo's build-directory lock
# queues the cargo calls that the frontend and Production Tool suites make (wasm builds).
# frontend and production-tool share one lane, in order: both install production-tool/canvas-engine's node_modules.
LANE_DEFS=("rust wasm conformance desktop" "engine" "frontend production-tool" "middleware mock-backend terraform image licences")
lanes=()
for def in "${LANE_DEFS[@]}"; do
  lane=""
  for s in "${run_list[@]}"; do [[ " $def " == *" $s "* ]] && lane+="$s "; done
  [[ -n "$lane" ]] && lanes+=("$lane")
done
# Anything named that no lane lists (the e2e and flags-on suites) goes last, alone in its lane.
for s in "${run_list[@]}"; do
  listed=0; for lane in "${lanes[@]}"; do [[ " $lane" == *" $s "* ]] && listed=1; done
  [[ $listed -eq 0 ]] && lanes+=("$s ")
done

if [[ "$parallel" != 1 || ${#lanes[@]} -le 1 ]]; then
  run_lane "${run_list[@]}"
else
  echo "lanes at the same time: $(printf '[%s] ' "${lanes[@]%% }")"
  pids=()
  for lane in "${lanes[@]}"; do
    read -ra members <<<"$lane"
    run_lane "${members[@]}" & pids+=($!)
  done
  wait "${pids[@]}"
  # Timing-sensitive tests (a log line read right after a request, a job polled against a clock) can fail only
  # because the lanes loaded the machine. A suite that failed here runs once more, alone: it counts as passed
  # if it passes on a quiet machine, and the first run's log is kept and named in the report. A real failure
  # fails both times and is reported as FAIL.
  for s in "${run_list[@]}"; do
    if read -r v _ <"$logdir/$s.result" 2>/dev/null && [[ "$v" == FAIL ]]; then
      cp "$logdir/$s.log" "$logdir/$s.first-run.log"
      echo "retry: $s failed while other suites were running; running it again alone"
      run_suite "$s"
      read -r v2 secs2 <"$logdir/$s.result"
      [[ "$v2" == pass ]] && echo "retried $secs2" >"$logdir/$s.result"
    fi
  done
fi

# Report in suite order, whichever lane finished first.
for s in "${run_list[@]}"; do
  if ! read -r verdict secs <"$logdir/$s.result" 2>/dev/null; then
    verdict=FAIL secs=0
    echo "suite produced no result" >>"$logdir/$s.log"
  fi
  printf '── %-13s ' "$s"
  if [[ "$verdict" == pass ]]; then
    result[$s]=pass; printf 'pass  (%ss)\n' "$secs"
  elif [[ "$verdict" == retried ]]; then
    result[$s]=pass; printf 'pass  (%ss alone) after failing under load; first run: %s\n' "$secs" "$logdir/$s.first-run.log"
    retried_any=1
  else
    result[$s]=FAIL; failed=1; printf 'FAIL  (%ss)  log: %s\n' "$secs" "$logdir/$s.log"
    tail -n 25 "$logdir/$s.log" | sed 's/^/   │ /'
  fi
done

if [[ $failed -eq 0 ]]; then
  echo "all checks passed: ${run_list[*]}"
  if [[ -n "${retried_any:-}" ]]; then
    echo "note: a suite passed only on its retry (see above); the first run's log is kept in $logdir"
  else
    rm -rf "$logdir"
  fi
else
  echo "checks failed; full logs in $logdir"
fi
exit $failed
