#!/usr/bin/env bash
# A second, empty category database next to napkin_category in the same Postgres, migrated the same way, so a
# corpus built another way (the Claude Code one) can be compared with the first. Postgres must be up
# (`docker compose --env-file spark.env up -d postgres`). Usage: seed-local/new-corpus-db.sh napkin_category_claude
set -euo pipefail
name="${1:?database name, e.g. napkin_category_claude}"
here="$(cd "$(dirname "$0")" && pwd)"
set -a; . "$here/spark.env"; set +a
docker compose --env-file "$here/spark.env" -f "$here/compose.yaml" exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U postgres -d postgres <<SQL
CREATE DATABASE $name OWNER napkin_category_owner;
GRANT CONNECT, TEMPORARY ON DATABASE $name TO napkin_category_app;
SQL
cd "$here/../../layers-service" && uv sync --no-dev && uv run --no-dev python -m napkin_layers.migrate \
  --dsn "postgresql://postgres:$POSTGRES_PASSWORD@127.0.0.1/$name" --kind category \
  --owner-role napkin_category_owner --app-role napkin_category_app
echo "ready: postgresql://napkin_category_app:\$CATEGORY_APP_PASSWORD@127.0.0.1/$name"
