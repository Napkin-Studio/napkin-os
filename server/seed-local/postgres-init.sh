#!/bin/sh
# First start only: the roles and database layers-service's migrate expects
# (infra/scripts/provision-databases.sh does the same on Aurora).
set -e
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" -v app_pw="$CATEGORY_APP_PASSWORD" <<'SQL'
CREATE ROLE napkin_category_owner NOLOGIN;
CREATE ROLE napkin_category_app LOGIN PASSWORD :'app_pw';
GRANT napkin_category_owner TO CURRENT_USER;
CREATE DATABASE napkin_category OWNER napkin_category_owner;
GRANT CONNECT, TEMPORARY ON DATABASE napkin_category TO napkin_category_app;
SQL
