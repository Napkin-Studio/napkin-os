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
cd ../../layers-service && uv sync
uv run python -m napkin_layers.migrate \
  --dsn "postgresql://postgres:$POSTGRES_PASSWORD@127.0.0.1/napkin_category" --kind category \
  --owner-role napkin_category_owner --app-role napkin_category_app
```

Check each service before a run:

```sh
curl -s 127.0.0.1:8000/v1/models                       # gpt-oss-120b
curl -s '127.0.0.1:8888/search?q=cso+ireland&format=json' | head -c 300
curl -s 127.0.0.1:8001/v1/models                       # laya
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
