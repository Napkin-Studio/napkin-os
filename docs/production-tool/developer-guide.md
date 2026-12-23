# Napkin Production Tool: developer guide

How to run the Production Tool on your own computer, test it and change it. For what the tool does
and how to use it, see the [user guide](guide.md).

Related documents:
- the [provider reference](provider-reference.md): every model, its price, what we send and what
  each provider accepts (generated; do not edit by hand);
- the provider research notes: [`providers.md`](providers.md);
- the feature records in [`features/`](../../features/), e.g. `model-choice.clan`,
  `harness-errors.clan`, `harness-pathways.clan`, `default-models.clan`.

## Prerequisites

| Tool | Version / note |
|---|---|
| uv | With Python 3.12 (the relay requires `>=3.12,<3.13`). |
| Node | 20, as CI uses. If your shell's `npm`/`node` are nvm lazy-load wrappers that fail ("command not found: _load_nvm"), put the real binaries first: `export PATH="$HOME/.nvm/versions/node/v20.20.2/bin:$PATH"`. |
| Rust | With the `wasm32-unknown-unknown` target: `rustup target add wasm32-unknown-unknown`. |
| wasm-bindgen-cli | Must match `crates/napkin-wasm/Cargo.toml`, currently **0.2.128**: `cargo install wasm-bindgen-cli --version 0.2.128 --locked`. |
| terraform | Only if your changes reach `infra/`; the check script runs it then. |

## One-time setup

1. Turn on the repo's git hooks: `git config core.hooksPath .githooks`.
2. Build the CLAN store's wasm. Without it, the web app fails at start with *"Failed to resolve import ./wasm/napkin_wasm.js"*.
   ```
   cd production-tool/clan-store && npm ci && npm run build
   ```
3. Install the web app's packages: `cd production-tool/web && npm ci`.
4. Put the Runway key in a `.env` file at the repo root. It's gitignored; **never commit it**. Without it, only the free mock provider runs:
   ```
   RUNWAY_API_KEY=...
   ```
   With no key, Runway is skipped at start, with a log line like "provider runway failed to start". Steps routed only to it can't run.

## Start the relay (the local server)

The local relay keeps its jobs, quotas and spend under its `--data` dir (`state/`, `relay/store.py` FileStore), so a restart forgets nothing: it polls every unfinished job again at once, and a result the provider finished meanwhile still lands. Delete `state/` to start clean. There is no sign-in: it runs every request as a fixed local person (the identity seam, `relay/identity.py`). The hosted relay has no identity source until the Napkin OS sign-in is wired in (features/os-sign-in), so it answers 401 to everything. Set `NAPKIN_LOCAL_USER=handle@agency` to run as someone other than `local@napkin`.

```
cd production-tool/relay
set -a; source ../../.env; set +a        # loads the keys into this shell only
LOCAL_CONFIG=/path/to/config.json uv run --frozen --python 3.12 python -m local --port 8787
```

- **Config:**
  - Without `LOCAL_CONFIG`, every step runs on the free **mock** provider, which returns your input stamped "MOCK".
  - With `LOCAL_CONFIG`, it reads your config file (same shape as `contracts/examples/config.*.json`) and re-reads it every 30 s, so routing and flag changes need no restart.
  - A config names only what differs from the defaults in `contracts/config.schema.json` (features/config-defaults.clan): a step it does not route runs on Runway (shot_list, stitch and cutout on no provider), a flag it does not set takes its default, and the director runs its newest prompt. So `contracts/examples/config.live.json`, which routes nothing, runs every step on Runway; route a step to the mock with e.g. `"frame": ["mock"]`.
- **No director model configured** (`ANTHROPIC_API_KEY` or `NAPKIN_MODEL_API` unset): a simple passthrough director writes prompts from the shot text. That's fine for testing routing; it isn't representative of prompt quality.
- **Use `--frozen`:** without it, `uv` rewrites the out-of-date `uv.lock` on every run (see [Gotchas](#gotchas)).

## Start the web app

```
cd production-tool/web
VITE_RELAY_URL=http://127.0.0.1:8787 npx vite --port 5173 --strictPort --host 127.0.0.1
```

Open **http://127.0.0.1:5173**:
- **Use `127.0.0.1`, not `localhost`.** Vite can bind to IPv6 (`::1`) while the relay listens on IPv4, and then one side can't reach the other.
- **Dev switch:** the **⚙ Dev** button picks the config. Use "From the relay (GET /config)" to follow your local relay.
- **Spending:** jobs routed to Runway spend real money on the key in your `.env`.

## Running the tests

| What | Command |
|---|---|
| Relay | `cd production-tool/relay && uv run --frozen --python 3.12 --with pytest --with 'moto[dynamodb]' --with 'moto[s3]' --with 'moto[ssm]' python -m pytest -q` |
| Contracts | `uv run --no-project --with jsonschema --with rfc3339-validator python production-tool/contracts/check.py` |
| Web | `cd production-tool/web && npm run lint && npm test && npm run build:web` |
| Everything a change reaches | `scripts/check.sh` from the repo root (`--list` shows what will run; `--base <branch>` compares against another branch) |

The pre-push hook runs `scripts/check.sh` and refuses the push if it fails. Never use `--no-verify`.

## Gotchas

- **`History.tsx` vs `history.ts`:** on macOS, `import './ui/History'` used to resolve to `history.ts`, and the app failed at start. The helper is now `historyItems.ts` (fixed 2026-10-08). If a stale cache shows the old error, restart Vite with `--force`.
- **`uv.lock` rewritten:** `relay/uv.lock` and `stitch/uv.lock` are behind `pyproject.toml` (moto is missing from the dev group), so any `uv run` without `--frozen` rewrites them. Restore them with `git checkout -- production-tool/relay/uv.lock production-tool/stitch/uv.lock` until they're regenerated.
- **A new branch's checks reach `infra/`:** with no upstream, `scripts/check.sh` compares against `develop`, which pulls in the whole Production Tool history, including `infra/`. That needs terraform installed. Use `--base <your base branch>` to check only your own changes.

## Changing things: the feature workflow

Every non-trivial change gets a feature record and an approved design before code:
- `scripts/feature new`, `show`, `status` and `log`;
- the rules are in [`CLAUDE.md`](../../CLAUDE.md) and [`features/README.md`](../../features/README.md).

Branches are `feat/<slug>`. Pull requests go into `develop` and are squash-merged.

## Testing the providers

- **Every step on every provider pathway, offline:** `production-tool/relay/tests/test_pathways.py`
  runs each step through the relay and the real Runway adapter against a stand-in of Runway, and checks every request against the provider's published schema.
- **Refresh those schemas:** `uv run --frozen --python 3.12 python scripts/refresh_provider_schemas.py`
  in `production-tool/relay` (`--check` shows what changed).
- **Cost per ad:** `scripts/ad_costs.py` (contracts/cost-model.json priced by contracts/pricing.py). Live checks a person runs (in `production-tool/relay`): Aleph 2 access, `scripts/runway_smoke.py --live --max-usd 2 --ops clip_edit --video-url <https 4 s mp4> --input-s 4 --range 1-3 --keyframe-url <https image>`; a stopped render's charge, `scripts/runway_smoke.py --live --max-usd 2 --ops clip --model veo3.1_fast --duration 4 --image-url <https image> --cancel-after 15`.
- **A real run, with a spending cap:** `scripts/runway_smoke.py --live --max-usd 1 --image-url
  <https picture> --video-url <https clip>`. It's a dry run without `--live`, and reads the key only from your environment.
- **The provider reference page:** regenerate it with `scripts/provider_reference.py` after a sheet
  or schema changes; a test fails until you do.
