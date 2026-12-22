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
#   scripts/check.sh --quick           while you work: leaves out the Production Tool's browser specs and 3D rounds. The
#                                      push hook never uses it: a push runs everything.
# It says which tools are missing before it runs anything, and takes a free port for the browser specs.
#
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
if ((BASH_VERSINFO[0] < 4)); then
  echo "check.sh: this needs bash 4 or newer; you have $BASH_VERSION (the one a Mac comes with is from 2007)." >&2
  echo "  brew install bash, then open a new terminal." >&2
  exit 3
fi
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

base="" range="" only="" list=0 all=0 browser=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base)  base="$2"; shift 2 ;;
    --range) range="$2"; shift 2 ;;
    --only)  only="$2"; shift 2 ;;
    --all)   all=1; shift ;;
    --list)  list=1; shift ;;
    --quick) browser=0; shift ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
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
      production-tool/set-engine/*)
        # napkin-web's image bundles the Set engine web imports (Dockerfile, production stage; features/set-engine.clan)
        want[production-tool]=1; want[image]=1 ;;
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

# --- the tools those suites need, said at once --------------------------------
# A git hook or a background shell may have a shorter PATH than your terminal: look where the installers put things.
for p in "$HOME/.cargo/bin" "$HOME/.local/bin" /opt/homebrew/bin /usr/local/bin; do
  [[ -d "$p" && ":$PATH:" != *":$p:"* ]] && PATH="$PATH:$p"
done
export PATH
declare -A TOOLS=(
  [rust]="cargo" [wasm]="cargo" [conformance]="cargo node" [frontend]="cargo node npm" [desktop]="cargo"
  [engine]="uv soffice pdftoppm" [middleware]="uv" [mock-backend]="uv" [terraform]="terraform"
  [production-tool]="cargo node npm uv" [image]="docker"
)
tool_help() {
  case "$1" in
    cargo) echo "Rust: https://rustup.rs" ;;
    node|npm) echo "Node 20 or newer: https://nodejs.org (or nvm, fnm, brew install node)" ;;
    uv) echo "uv: https://docs.astral.sh/uv (or brew install uv)" ;;
    docker) echo "Docker: https://docs.docker.com/get-docker" ;;
    terraform) echo "Terraform: https://developer.hashicorp.com/terraform/install" ;;
    soffice) echo "LibreOffice: https://www.libreoffice.org (it installs soffice)" ;;
    pdftoppm) echo "poppler: brew install poppler, or apt install poppler-utils" ;;
  esac
}
missing=0
declare -A said=()
for s in "${run_list[@]}"; do
  for t in ${TOOLS[$s]:-}; do
    [[ -n "${said[$t]:-}" ]] && continue
    command -v "$t" >/dev/null 2>&1 && continue
    said[$t]=1 missing=1
    echo "missing: $t (needed by $s). $(tool_help "$t")" >&2
  done
done
# The suites that build napkin-wasm also need Rust's web target and the bindgen of the crate's exact version.
if [[ $missing -eq 0 && " ${run_list[*]} " =~ \ (wasm|frontend|production-tool)\  ]]; then
  if [[ ! -d "$(rustc --print sysroot 2>/dev/null)/lib/rustlib/wasm32-unknown-unknown" ]]; then
    echo "missing: Rust's web target. rustup target add wasm32-unknown-unknown" >&2; missing=1
  fi
  bindgen="$(sed -n 's/.*wasm-bindgen = "=\([0-9.]*\)".*/\1/p' crates/napkin-wasm/Cargo.toml | head -1)"
  have="$(wasm-bindgen --version 2>/dev/null | awk '{print $2}')"
  if [[ -n "$bindgen" && "$have" != "$bindgen" ]]; then
    echo "missing: wasm-bindgen $bindgen (you have ${have:-none}). cargo install wasm-bindgen-cli --version $bindgen --locked" >&2; missing=1
  fi
fi
if [[ $missing -eq 1 ]]; then
  echo "check.sh: nothing was run. Install the above, or if they are installed, put them on PATH." >&2
  exit 3
fi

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
  cargo test -q "${CRATES[@]}" --all-targets
}
suite_wasm() {
  cargo build -q -p clan-sdk --target wasm32-unknown-unknown &&
  cargo build -q -p napkin-host --no-default-features --target wasm32-unknown-unknown &&
  cargo build -q -p napkin-wasm --target wasm32-unknown-unknown
}
suite_conformance() {
  cargo build -q -p clan-cli --release &&
  node test-sandbox/pipeline/conformance.mjs --clan "$root/target/release/clan"
}
suite_frontend() {
  # tests/ideation.test.ts bundles the canvas engine's slice from its sources (app/scripts/canvas-engine.mjs): its runtime dependencies.
  ( cd production-tool/canvas-engine && { [[ -f node_modules/rbush/package.json ]] || npm ci --omit=dev --no-audit --no-fund; } ) &&
  ( cd app &&
    { [[ -d node_modules && node_modules/.package-lock.json -nt package-lock.json ]] || npm ci --no-audit --no-fund; } &&
    npm run -s lint && npm test && npm run -s build )
}
suite_desktop() {
  cargo check -q -p clan-app
}
# The deck suite runs across the machine's cores (pytest-xdist) when it has four or more: about 3,200 tests, ~10 min on one
# core, ~1-2 min on twelve. --dist loadfile keeps each test file on one worker. Capped at 12 workers so the timing-sensitive
# server tests keep headroom. CHECK_SERIAL=1 runs it on one core as before. Plain bash 3 (macOS) syntax.
deck_pytest() {
  local n
  n=$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 1)
  if [[ "${CHECK_SERIAL:-}" == "1" || "$n" -lt 4 ]]; then
    uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" python -m pytest "$@"
    return
  fi
  n=$(( n - 2 )); if (( n > 12 )); then n=12; fi
  uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" --with pytest-xdist python -m pytest -n "$n" --dist loadfile "$@"
}
suite_engine() {
  ( cd engine/rag && BRIEF_TESTS_OFFLINE=1 uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" python -m pytest -q -p no:cacheprovider ) &&
  ( cd engine && DECK_SKIP_GUARD=1 uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" --with jsonschema python -m pytest -q -p no:cacheprovider -p pytest_skipguard visuals/tests ) &&
  ( cd engine/agent-server && BRIEF_TESTS_OFFLINE=1 uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" python -m pytest -q -p no:cacheprovider ) &&
  ( cd mock-agent && uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" python -m pytest -q -p no:cacheprovider ) &&
  ( cd engine && BRIEF_TESTS_OFFLINE=1 PYTHONPATH=. uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" python -m pytest -q -p no:cacheprovider territory/tests ) &&
  ( cd engine && uv run -q --no-project --python 3.12 "${PY_ENGINE_DEPS[@]}" python -c "$PY_DECK_IMPORTS" ) &&
  ( cd engine && PYTHONPATH=. BRIEF_TESTS_OFFLINE=1 DECK_SKIP_GUARD=1 DECK_REQUIRE_SOFFICE=1 deck_pytest -q -p no:cacheprovider -p pytest_skipguard deck/tests )
}
# ADVISORY: the deck suite as production runs it (all ten DECK_* flags at their defaults). Always exits 0; read the output.
suite_deck-flags-on() {
  echo "ADVISORY (non-blocking): deck suite with DECK_FLAGS=prod; see engine/deck/tests/FLAGS_ON_TRIAGE.md"
  ( cd engine && DECK_FLAGS=prod PYTHONPATH=. BRIEF_TESTS_OFFLINE=1 deck_pytest -q -p no:cacheprovider -rf deck/tests ) ||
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
  # The CLAN store's tests read files with the real `clan`: build ours when it is not installed.
  if [[ -z "${CLAN_BIN:-}" ]] && ! command -v clan >/dev/null; then
    cargo build -q -p clan-cli && export CLAN_BIN="$root/target/debug/clan" || return 1
  fi
  local install='{ [[ -d node_modules && node_modules/.package-lock.json -nt package-lock.json ]] || npm ci --no-audit --no-fund; }'
  ( cd production-tool/clan-store && eval "$install" && npm run -s build ) &&
  ( cd production-tool/canvas-engine && eval "$install" ) &&
  { [[ ! -f production-tool/set-engine/package.json ]] || ( cd production-tool/set-engine && eval "$install" ); } &&
  { [[ ! -f production-tool/web/package.json ]] || ( cd production-tool/web && eval "$install" ); } || return 1
  declare -A pids=()
  ( cd production-tool/relay && uv run -q --python 3.12 pytest -q ) >"$d/relay.log" 2>&1 & pids[relay]=$!
  ( cd production-tool/stitch && uv run -q --python 3.12 pytest -q ) >"$d/stitch.log" 2>&1 & pids[stitch]=$!
  uv run -q --no-project --with jsonschema --with rfc3339-validator python production-tool/contracts/check.py >"$d/contracts.log" 2>&1 & pids[contracts]=$!
  # The CLAN store's tests run against the real `clan` CLI; the canvas engine's are features/canvas-engine.clan's.
  ( cd production-tool/clan-store && npm run -s lint && npm test ) >"$d/clan-store.log" 2>&1 & pids[clan-store]=$!
  ( cd production-tool/canvas-engine && npm run -s lint && npm test -- --testTimeout=20000 ) >"$d/canvas-engine.log" 2>&1 & pids[canvas-engine]=$!
  # The Set plan's schema and kit match set-engine/src/plan/schema.ts (features/set-contracts.clan); runs on canvas-engine's TypeScript.
  node production-tool/set-engine/scripts/schema.mjs --check >"$d/set-schema.log" 2>&1 & pids[set-schema]=$!
  # The Set engine (features/set-engine.clan): lint, unit tests, the seeded fuzz and the bench's counts, in Node.
  if [[ -f production-tool/set-engine/package.json ]]; then
    ( cd production-tool/set-engine && npm run -s lint && npm test -- --testTimeout=20000 && npm run -s fuzz && npm run -s bench ) >"$d/set-engine.log" 2>&1 & pids[set-engine]=$!
  fi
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
  if [[ "$browser" != 1 ]]; then
    echo "   browser specs and Set acceptance: left out (--quick)"
    return 0
  fi
  # The browser half, after the rest: the web app's e2e specs (production-tool/web/e2e/README.md: real pointer events on
  # the dev server and its in-browser mock) and the Set engine's acceptance suite (production-tool/set-engine/acceptance/
  # README.md: the eight frozen red-team rounds and the fuzzer, on SwiftShader). They run side by side, each as wide as
  # this machine has cores for; one after the other they were 20 of this suite's 25 minutes. A system Chromium stands in
  # for Playwright's download when there is one. The two timing checks run alone at the end.
  if [[ -z "${E2E_CHROMIUM:-}" ]]; then
    for b in chromium chromium-browser google-chrome-stable "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; do
      command -v "$b" >/dev/null && { export E2E_CHROMIUM="$(command -v "$b")"; break; }
    done
  fi
  # The Set rounds always use Playwright's own Chromium: fetched once, and nothing to do when it is there.
  ( cd production-tool/web && npx playwright install chromium ) >"$d/chromium.log" 2>&1 || { echo "   Playwright's Chromium: could not be fetched"; tail -n 10 "$d/chromium.log"; return 1; }
  # A free port, so two checks on one machine never meet on 5199.
  export E2E_PORT="${E2E_PORT:-$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")}"
  local cores specs rounds
  cores=$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 4)
  specs="${E2E_WORKERS:-$(( cores / 5 < 1 ? 1 : cores / 5 ))}"          # 20 cores: 4 · 8 cores: 1
  rounds="${SET_ACCEPTANCE_JOBS:-$(( cores / 4 < 2 ? 2 : cores / 4 ))}"  # 20 cores: 5 · 8 cores: 2
  declare -A half=()
  if [[ -f production-tool/web/package.json ]]; then
    ( cd production-tool/web && E2E_SKIP_PERF=1 npm run -s e2e -- --workers="$specs" ) >"$d/e2e.log" 2>&1 & half[e2e]=$!
  fi
  if [[ -f production-tool/set-engine/package.json ]]; then
    ( cd production-tool/set-engine && node --test acceptance/frozen.test.mjs &&
      node acceptance/run.mjs --only round1,round2,round3,round4,round5,round6,round7,round8 --jobs "$rounds" --out "$d/set-acceptance" ) >"$d/set-rounds.log" 2>&1 & half[set-rounds]=$!
    # the fuzzer's seeds, dealt out: 20 cores in 4, 10 cores in 2, fewer in 1 (every seed runs either way)
    local parts=$(( cores / 5 < 1 ? 1 : cores / 5 > 4 ? 4 : cores / 5 )) k
    for ((k = 1; k <= parts; k++)); do
      ( cd production-tool/set-engine && SET_FUZZ_SHARD="$k/$parts" node acceptance/run.mjs --only fuzz --out "$d/set-fuzz-$k" ) >"$d/set-fuzz-$k.log" 2>&1 & half[set-fuzz-$k]=$!
    done
  fi
  for name in "${!half[@]}"; do
    if wait "${half[$name]}"; then echo "   $name: pass"; else echo "   $name: FAIL"; tail -n 40 "$d/$name.log"; rc=1; fi
  done
  [[ $rc -eq 0 ]] || return 1
  # The two checks that measure time, alone now that nothing else of ours runs, and with a second go: beside other work
  # they failed pushes with nothing wrong (4.8 ms against 2 ms, 2026-11-19), which is why they were CI only until
  # 2026-12-22. One busy moment passes the second time; a real slowdown fails both.
  if [[ -f production-tool/web/package.json ]]; then
    timed "image editor timing" "$d/e2e-perf.log" production-tool/web npm run -s e2e -- e2e/image-editor/perf.spec.ts --workers=1 || rc=1
  fi
  timed "canvas bench" "$d/canvas-bench.log" production-tool/canvas-engine npm run -s bench || rc=1
  [[ $rc -eq 0 ]] || return 1
  # Quarantined perf budget (web vite.config.ts): reported, never failing the check.
  if [[ -f production-tool/web/package.json ]] && ! ( cd production-tool/web && npm run -s test:perf >"$d/perf.log" 2>&1 ); then
    echo "   web perf budget (quarantined): over budget this run; not failing the check. Log: $d/perf.log"
  fi
}

# timed <name> <log> <folder> <command…>: a check that measures time, with a second go.
timed() {
  local name=$1 log=$2 dir=$3 go; shift 3
  for go in 1 2; do
    if ( cd "$dir" && "$@" ) >"$log" 2>&1; then
      echo "   $name: pass$([[ $go -eq 2 ]] && echo ' (second go)')"; return 0
    fi
  done
  echo "   $name: FAIL (twice)"; tail -n 40 "$log"; return 1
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
for s in "${run_list[@]}"; do
  printf '── %-13s ' "$s"
  start=$SECONDS
  if "suite_$s" >"$logdir/$s.log" 2>&1; then
    result[$s]=pass; printf 'pass  (%ss)\n' $((SECONDS - start))
  else
    result[$s]=FAIL; failed=1; printf 'FAIL  (%ss)  log: %s\n' $((SECONDS - start)) "$logdir/$s.log"
    tail -n 25 "$logdir/$s.log" | sed 's/^/   │ /'
  fi
done

if [[ $failed -eq 0 ]]; then
  echo "all checks passed: ${run_list[*]}"
  rm -rf "$logdir"
else
  echo "checks failed; full logs in $logdir"
fi
exit $failed
