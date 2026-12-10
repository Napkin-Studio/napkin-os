# The category seed on a DGX Spark, with no paid service

`python -m napkin.seed.run` builds the category corpus (facts, evidence and
dossier cells per leaf and lens, in `napkin_category`). Here every service it
needs runs on one DGX Spark (GB10, aarch64, 128 GB unified memory):

| service | what | port |
|---|---|---|
| vllm | gpt-oss-120b, OpenAI-compatible (`NAPKIN_MODEL_API=openai`) | 8000 |
| searxng | finds the pages (`NAPKIN_RESEARCH_WEB=searxng`); `websearch.py` fetches and reads them | 8888 |
| laya | Laya behind the Jev-compatible `/v1/systemone`, on CPU, for `--shadow` | 8001 |
| postgres | `napkin_category`, migrated by layers-service | 5432 |

All bind to 127.0.0.1. Feature record: `features/local-research-seed.clan`.

## Once

```sh
cd server/seed-local
cp spark.env.example spark.env          # fill the three secrets (openssl rand -hex 24)
set -a; . ./spark.env; set +a
docker compose --env-file spark.env up -d
docker compose logs -f vllm              # first start downloads ~65 GB of weights

# the database: tables, the taxonomy and the measure list
cd ../../layers-service && uv sync --no-dev     # --no-dev on a Spark: the test-only pgserver has no aarch64 wheel
uv run python -m napkin_layers.migrate \
  --dsn "postgresql://postgres:$POSTGRES_PASSWORD@127.0.0.1/napkin_category" --kind category \
  --owner-role napkin_category_owner --app-role napkin_category_app
```

Check each service before a run:

```sh
curl -s 127.0.0.1:8000/v1/models                       # gpt-oss-120b
curl -s '127.0.0.1:8888/search?q=cso+ireland&format=json' | head -c 300
curl -s 127.0.0.1:8001/health                          # laya (serves /health and /v1/systemone only)
```

## A run

From `server/`, with the env loaded (`set -a; . seed-local/spark.env; set +a`):

```sh
uv run python -m napkin.seed.run --shadow \
  --dsn "postgresql://napkin_category_app:$CATEGORY_APP_PASSWORD@127.0.0.1/napkin_category" \
  --run-dir runs/spark-pilot --market IE --verticals finance qsr telco --concurrency 4

uv run python -m napkin.seed.report --run-dir runs/spark-pilot
```

Pause with `touch runs/spark-pilot/PAUSE`, stop with `touch runs/spark-pilot/STOP`
or Ctrl-C, resume by running the same command. Every search and model answer
is cached in the run dir.

## Watching a run, and reading what happened after one

The terminal shows what the run is doing now: each page it fetches, Laya's score
for it, the main model reading and choosing, the facts it extracted, a line per
finished unit, and a progress bar with elapsed time, an ETA and model usage.

The full record is `<run-dir>/run.log` (here `runs/spark-pilot/run.log`). It is
appended to on every start, so a resumed run continues the same file. It holds
every stage with a timestamp and the leaf and lens it belongs to, every URL and
HTTP status (httpx), Laya's score for every page and fact, each rejected fact
and why, every retry and wait, and the traceback of any failure or crash. The
password in the DSN is masked. After a failure, read the end of that file first;
`units.jsonl` has one JSON row per unit and `status.json` the counts.

## Comparing three corpora: Aurora (Claude on the API), the Spark (gpt-oss) and Claude Code

`--claude-only` runs the whole seed through the Claude Code CLI with no local model, SearXNG or Laya: Haiku
searches (`--claude-search-model`), our own code fetches the pages and checks every quote against them, and
Sonnet (`--claude-model`) chooses pages, extracts and writes cells. Every call is priced by the CLI; the run
summary and `run.log` carry `claude: {cost_usd, calls, tokens, by_purpose}`, and the bar shows the running cost.
It spends the CLI account's money (each call is capped by `--claude-budget`, default $0.50). It needs only Postgres.

```sh
docker compose --env-file spark.env up -d postgres
seed-local/new-corpus-db.sh napkin_category_claude          # an empty database, so the corpora stay apart
set -a; . seed-local/spark.env; set +a                       # from server/
uv run --no-dev python -m napkin.seed.run --claude-only --market IE --run-dir runs/spark-claude \
  --dsn "postgresql://napkin_category_app:$CATEGORY_APP_PASSWORD@127.0.0.1/napkin_category_claude" \
  --verticals alcohol --concurrency 3
```

Then export each corpus for the same leaves (Aurora too, over a tunnel, or from an export a person runs) and compare:

```sh
uv run --no-dev python -m napkin.seed.compare export --dsn <dsn> --leaves alcohol.irish_whiskey ... --out claude.json
uv run --no-dev python -m napkin.seed.compare report --corpus spark=spark.json --corpus claude=claude.json \
  --corpus aurora=aurora.json --cost spark=0 --cost claude=runs/spark-claude/run.log --cost aurora=<dollars> --out runs/compare
# mark `correct` y/n in runs/compare/handcheck_blind.csv (the corpus is not named in it), then:
uv run --no-dev python -m napkin.seed.compare score --out runs/compare
```

`--claude-fallback [MODEL]` is the smaller step: keep the local model and ask Claude only when it fails an
extraction or a cell.

## Putting the corpus into Aurora (`napkin.seed.sync`)

Feature record: `features/aurora-corpus-sync.clan`. The sync replays the local corpus into another
`napkin_category` through `layers.append_fact`, so a target that already holds facts is merged into (corroborated,
added, contested, superseded), never overwritten, and nothing is edited or deleted. It does not use
`napkin_layers.copy`, which needs an empty target.

```sh
# 1. sign in and open the tunnel (Aurora has no public endpoint); leave it running, close it when done
aws sso login --profile napkin
ADMIN=$(aws ec2 describe-instances --profile napkin --region eu-west-1 --filters Name=tag:Name,Values=napkin-staging-admin \
          Name=instance-state-name,Values=running --query 'Reservations[0].Instances[0].InstanceId' --output text)
HOST=$(aws rds describe-db-clusters --profile napkin --region eu-west-1 --query 'DBClusters[0].Endpoint' --output text)
aws ssm start-session --profile napkin --region eu-west-1 --target "$ADMIN" \
  --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters host="$HOST",portNumber=5432,localPortNumber=5433

# 2. the app-role DSN, in a file only you can read (a DSN may be given as @file, so the password is never an argument)
( umask 077; echo "postgresql://napkin_category_app:$(aws secretsmanager get-secret-value --profile napkin \
    --region eu-west-1 --secret-id napkin-staging/db/napkin_category --query SecretString --output text \
    | jq -r .password)@127.0.0.1:5433/napkin_category?sslmode=require" > ~/.aurora-category.dsn )

# 3. from server/: a dry run first (every write is done and rolled back; reads Aurora, changes nothing), then one leaf, then more
set -a; . seed-local/spark.env; set +a
LOCAL="postgresql://napkin_category_app:$CATEGORY_APP_PASSWORD@127.0.0.1/napkin_category"
uv run --no-dev python -m napkin.seed.sync --from "$LOCAL" --to @~/.aurora-category.dsn --leaves telco.mvnos --dry-run
uv run --no-dev python -m napkin.seed.sync --from "$LOCAL" --to @~/.aurora-category.dsn --leaves telco.mvnos
uv run --no-dev python -m napkin.seed.sync --from "$LOCAL" --to @~/.aurora-category.dsn --leaves $(cat leaves.txt)
```

Each run re-reads every cited page and sends a fact only with the quotes the page still holds; a fact whose
page is gone or whose quote is no longer there stays local and is listed with the reason. A run that verifies
fewer than `--min-verified` (default 90%) of its facts stops before it writes anything. The report
(`runs/sync/sync-<time>.json`) has the outcome per leaf (`created`, `corroborated`, `added`, `contested`,
`superseded`, `history`, `undated`, `refused`, `held:<reason>`), the held and refused facts, and the cells.
Running it again changes nothing: a replayed fact leaves a decision with a fixed id, and its fact is skipped
without a fetch. A dry run's outcomes are against Aurora as it is now, one fact at a time, and its cells say
`would confirm`, since the facts they cite were rolled back.

Aurora only pauses with no connection: close the tunnel and delete `~/.aurora-category.dsn` when done.

## Running a unit again

A unit whose cell is still fresh is skipped. `--refresh` runs it anyway: its searches, facts and cell are
redone, and the new cell version replaces the old one. Use it to rerun after changing the pipeline.

## What to know

- **Comparing models.** The model cache is keyed by the route's model, so a
  second model in the same run dir reads the same cached pages and answers
  afresh. Change `routes.json` (or `SEED_MODEL` in compose) and run again.
- **Effort.** The openai wire sends no effort; gpt-oss's reasoning effort is
  `NAPKIN_MODEL_EXTRA_BODY`. A route's `effort` changes the cache key only.
- **Shadow.** `--shadow` scores each page before the main model chooses and
  each written fact against its quotes. The scores are in `units.jsonl` under
  `laya` and change nothing. The report lines them up with what the pipeline
  did, and `handcheck.csv` is the sample a person marks.
- **Throttling.** SearXNG's own 429 makes the run wait (control.py); an engine
  that will not answer is named in the gap (`SearXNG found nothing
  (unresponsive: …)`), so the report shows which engines throttled.
- **Loading upstream.** `layers-service/napkin_layers/copy.py` copies a finished
  local category database into an empty Aurora one. Decide how existing Aurora
  contents are merged before the full run (the feature's open question).
