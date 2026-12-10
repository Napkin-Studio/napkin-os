#!/bin/bash
# Copy staging's data into production (features/production-environment): for
# the rehearsals and for the cutover, the same script every time. Run by a
# person from a laptop logged in with `aws sso login --profile napkin`, after
# infra/envs/production is applied (its migration.tf). Every step prints counts
# from both sides, so a difference shows before anyone relies on the copy.
#
#   copy-staging-to-production.sh counts        read only: what each side holds
#   copy-staging-to-production.sh counts staging  read only: staging's side alone (before production exists)
#   copy-staging-to-production.sh layers        the knowledge-layer databases (pg_dump, pg_restore)
#   copy-staging-to-production.sh qdrant        the RAG stores (Qdrant snapshots, recovered from S3)
#   copy-staging-to-production.sh workspaces    web's EFS (DataSync mirror), then restarts production web
#   copy-staging-to-production.sh all           layers, qdrant, workspaces, counts
#   copy-staging-to-production.sh web <staging|production> <0|1>
#                                               scale a stack's web service (the cutover's freeze)
#   copy-staging-to-production.sh rollback-workspaces
#                                               after the cutover only: production's workspaces back
#                                               onto staging's EFS, made whole first (needs
#                                               rollback_copy = true applied in infra/envs/production)
#
# Production's web should be stopped while `workspaces` mirrors into it; the
# step does that itself and starts it again, and the first request then
# rebuilds the catalog and slims each tenant once. The cutover runbook is in
# infra/README.md ("Production and the cutover").
#
# Nothing here writes to staging except `web staging 0|1` and
# `rollback-workspaces`.
set -euo pipefail

export AWS_PROFILE="${AWS_PROFILE:-napkin}"
REGION="${AWS_REGION:-eu-west-1}"
STAGING="${STAGING:-napkin-staging}"
PRODUCTION="${PRODUCTION:-napkin-production}"
STAMP="${STAMP:-$(date -u +%Y%m%dT%H%M%SZ)}"

aws() { command aws --region "$REGION" "$@"; }
say() { printf '\n== %s\n' "$*"; }
die() { echo "error: $*" >&2; exit 1; }

account() { aws sts get-caller-identity --query Account --output text; }
bucket() { echo "$PRODUCTION-migration-$(account)"; }

instance_of() { # <stack> <role: admin|rag> -> instance id
  aws ec2 describe-instances --filters "Name=tag:Name,Values=$1-$2" "Name=instance-state-name,Values=running" \
    --query 'Reservations[0].Instances[0].InstanceId' --output text
}

ip_of() { # <stack> <role> -> private ip
  aws ec2 describe-instances --filters "Name=tag:Name,Values=$1-$2" "Name=instance-state-name,Values=running" \
    --query 'Reservations[0].Instances[0].PrivateIpAddress' --output text
}

# Run a shell script on an instance through SSM and print what it printed.
# Fails when the script fails.
on() { # <instance id> <script>
  local id=$1 script=$2 cmd status
  [ "$id" != "None" ] && [ -n "$id" ] || die "no running instance to run on"
  cmd=$(aws ssm send-command --instance-ids "$id" --document-name AWS-RunShellScript \
    --timeout-seconds 7200 \
    --parameters "$(jq -n --arg s "$script" '{commands: [$s], executionTimeout: ["7200"]}')" \
    --query Command.CommandId --output text)
  while :; do
    sleep 5
    status=$(aws ssm get-command-invocation --command-id "$cmd" --instance-id "$id" \
      --query Status --output text 2>/dev/null || echo Pending)
    case "$status" in Pending | InProgress | Delayed) ;; *) break ;; esac
  done
  aws ssm get-command-invocation --command-id "$cmd" --instance-id "$id" \
    --query StandardOutputContent --output text | sed '/^$/d'
  aws ssm get-command-invocation --command-id "$cmd" --instance-id "$id" \
    --query StandardErrorContent --output text | sed '/^$/d' >&2
  [ "$status" = "Success" ] || die "$status on $id (command $cmd)"
}

# The connection to a stack's Aurora as the master user, on its admin host.
pg_env() { # <stack>
  cat <<EOF
export AWS_DEFAULT_REGION=$REGION
cfg=\$(aws ssm get-parameter --name /$1/db/databases --query Parameter.Value --output text)
master=\$(aws secretsmanager get-secret-value --secret-id "\$(jq -r .master_secret_arn <<<"\$cfg")" --query SecretString --output text)
export PGHOST=\$(jq -r .host <<<"\$cfg") PGPORT=\$(jq -r .port <<<"\$cfg") PGSSLMODE=require
export PGUSER=\$(jq -r .username <<<"\$master") PGPASSWORD=\$(jq -r .password <<<"\$master")
dbs=\$(jq -r '.databases | keys[]' <<<"\$cfg")
EOF
}

# Rows per table in every layer database of a stack.
pg_counts() { # <stack>
  on "$(instance_of "$1" admin)" "set -euo pipefail
$(pg_env "$1")
for db in \$dbs; do
  psql -d \"\$db\" -Atq -v ON_ERROR_STOP=1 <<'SQL' | sed \"s/^/\$db /\"
SELECT format('SELECT %L || '' '' || count(*) FROM %I.%I', schemaname || '.' || relname, schemaname, relname)
  FROM pg_stat_user_tables ORDER BY 1 \\gexec
SQL
done"
}

# Points per collection in every Qdrant store of a stack.
qdrant_counts() { # <stack>
  local ip
  ip=$(ip_of "$1" rag)
  on "$(instance_of "$1" admin)" "set -euo pipefail
export AWS_DEFAULT_REGION=$REGION
stores=\$(aws ssm get-parameter --name /$1/rag/stores --query Parameter.Value --output text)
for s in \$(jq -r '.stores | keys[]' <<<\"\$stores\"); do
  port=\$(jq -r --arg s \"\$s\" '.stores[\$s].port' <<<\"\$stores\")
  key=\$(aws secretsmanager get-secret-value --secret-id \"\$(jq -r --arg s \"\$s\" '.stores[\$s].api_key_secret_arn' <<<\"\$stores\")\" --query SecretString --output text)
  for c in \$(curl -sf -H \"api-key: \$key\" http://$ip:\$port/collections | jq -r '.result.collections[].name'); do
    n=\$(curl -sf -H \"api-key: \$key\" -H 'content-type: application/json' -X POST http://$ip:\$port/collections/\$c/points/count -d '{\"exact\":true}' | jq -r .result.count)
    echo \"\$s/\$c \$n\"
  done
done"
}

efs_size() { # <stack>
  aws efs describe-file-systems --creation-token "$1-web" \
    --query 'FileSystems[0].SizeInBytes.Value' --output text
}

counts() {
  if [ "${1:-}" = "staging" ]; then
    say "Staging's knowledge layers: rows per table"; pg_counts "$STAGING"
    say "Staging's Qdrant: points per collection"; qdrant_counts "$STAGING"
    say "Staging's web EFS: bytes"; efs_size "$STAGING"
    return
  fi
  say "Knowledge layers: rows per table"
  diff <(pg_counts "$STAGING" | sort) <(pg_counts "$PRODUCTION" | sort) \
    --label staging --label production && echo "same on both sides"
  say "Qdrant: points per collection"
  diff <(qdrant_counts "$STAGING" | sort) <(qdrant_counts "$PRODUCTION" | sort) \
    --label staging --label production && echo "same on both sides"
  say "Web EFS: bytes (metered, lags by up to an hour; the DataSync report is exact)"
  echo "staging    $(efs_size "$STAGING")"
  echo "production $(efs_size "$PRODUCTION")"
}

layers() {
  local b
  b=$(bucket)
  say "Dumping staging's layer databases to s3://$b/$STAMP/pg/"
  on "$(instance_of "$STAGING" admin)" "set -euo pipefail
$(pg_env "$STAGING")
for db in \$dbs; do
  pg_dump -Fc -d \"\$db\" | aws s3 cp - s3://$b/$STAMP/pg/\$db.dump
  echo \"\$db dumped\"
done"
  say "Restoring them into production (each database replaced, its owner role kept)"
  on "$(instance_of "$PRODUCTION" admin)" "set -euo pipefail
$(pg_env "$PRODUCTION")
for db in \$dbs; do
  aws s3 cp s3://$b/$STAMP/pg/\$db.dump /tmp/\$db.dump --quiet
  pg_restore --clean --if-exists --single-transaction --exit-on-error -d \"\$db\" /tmp/\$db.dump
  rm -f /tmp/\$db.dump
  echo \"\$db restored\"
done"
  say "Rows per table"
  diff <(pg_counts "$STAGING" | sort) <(pg_counts "$PRODUCTION" | sort) \
    --label staging --label production && echo "same on both sides"
}

qdrant() {
  local b sip pip
  b=$(bucket)
  sip=$(ip_of "$STAGING" rag)
  pip=$(ip_of "$PRODUCTION" rag)
  say "Snapshotting staging's Qdrant collections to s3://$b/$STAMP/qdrant/"
  on "$(instance_of "$STAGING" admin)" "set -euo pipefail
export AWS_DEFAULT_REGION=$REGION
stores=\$(aws ssm get-parameter --name /$STAGING/rag/stores --query Parameter.Value --output text)
for s in \$(jq -r '.stores | keys[]' <<<\"\$stores\"); do
  port=\$(jq -r --arg s \"\$s\" '.stores[\$s].port' <<<\"\$stores\")
  key=\$(aws secretsmanager get-secret-value --secret-id \"\$(jq -r --arg s \"\$s\" '.stores[\$s].api_key_secret_arn' <<<\"\$stores\")\" --query SecretString --output text)
  for c in \$(curl -sf -H \"api-key: \$key\" http://$sip:\$port/collections | jq -r '.result.collections[].name'); do
    snap=\$(curl -sf -X POST -H \"api-key: \$key\" \"http://$sip:\$port/collections/\$c/snapshots?wait=true\" | jq -r .result.name)
    curl -sf -H \"api-key: \$key\" \"http://$sip:\$port/collections/\$c/snapshots/\$snap\" | aws s3 cp - s3://$b/$STAMP/qdrant/\$s/\$c.snapshot
    curl -sf -X DELETE -H \"api-key: \$key\" \"http://$sip:\$port/collections/\$c/snapshots/\$snap\" >/dev/null
    echo \"\$s/\$c snapshotted\"
  done
done"
  say "Recovering them in production (each collection replaced)"
  on "$(instance_of "$PRODUCTION" admin)" "set -euo pipefail
export AWS_DEFAULT_REGION=$REGION
stores=\$(aws ssm get-parameter --name /$PRODUCTION/rag/stores --query Parameter.Value --output text)
for obj in \$(aws s3 ls --recursive s3://$b/$STAMP/qdrant/ | awk '{print \$4}'); do
  s=\$(basename \"\$(dirname \"\$obj\")\"); c=\$(basename \"\$obj\" .snapshot)
  port=\$(jq -r --arg s \"\$s\" '.stores[\$s].port // empty' <<<\"\$stores\")
  [ -n \"\$port\" ] || { echo \"\$s: no such store in production; \$c skipped\"; exit 1; }
  key=\$(aws secretsmanager get-secret-value --secret-id \"\$(jq -r --arg s \"\$s\" '.stores[\$s].api_key_secret_arn' <<<\"\$stores\")\" --query SecretString --output text)
  url=\$(aws s3 presign s3://$b/\$obj --expires-in 3600)
  curl -sf -X PUT -H \"api-key: \$key\" -H 'content-type: application/json' \
    \"http://$pip:\$port/collections/\$c/snapshots/recover?wait=true\" \
    -d \"\$(jq -n --arg u \"\$url\" '{location: \$u, priority: \"snapshot\"}')\" >/dev/null
  echo \"\$s/\$c recovered\"
done"
  say "Points per collection"
  diff <(qdrant_counts "$STAGING" | sort) <(qdrant_counts "$PRODUCTION" | sort) \
    --label staging --label production && echo "same on both sides"
}

web() { # <staging|production> <count>
  local stack
  case "$1" in staging) stack=$STAGING ;; production) stack=$PRODUCTION ;; *) die "web staging|production 0|1" ;; esac
  aws ecs update-service --cluster "$stack" --service web --desired-count "$2" \
    --query 'service.[serviceName,desiredCount]' --output text
  aws ecs wait services-stable --cluster "$stack" --services web
  echo "$stack web: $(aws ecs describe-services --cluster "$stack" --services web --query 'services[0].runningCount' --output text) running"
}

task_arn() { # <task name>
  aws datasync list-tasks --query "Tasks[?Name=='$1'].TaskArn | [0]" --output text
}

datasync_run() { # <task arn>
  local task=$1 exec status
  [ "$task" != "None" ] && [ -n "$task" ] || die "no such DataSync task (is infra/envs/production applied?)"
  exec=$(aws datasync start-task-execution --task-arn "$task" --query TaskExecutionArn --output text)
  while :; do
    sleep 15
    status=$(aws datasync describe-task-execution --task-execution-arn "$exec" --query Status --output text)
    echo "  $status"
    case "$status" in SUCCESS | ERROR) break ;; esac
  done
  aws datasync describe-task-execution --task-execution-arn "$exec" \
    --query '{files_transferred: FilesTransferred, files_deleted: FilesDeleted, files_verified: FilesVerified, bytes: BytesTransferred, files_at_source: EstimatedFilesToTransfer}' --output table
  [ "$status" = "SUCCESS" ] || die "DataSync $exec: $status"
}

workspaces() {
  say "Stopping production web while its workspaces are replaced"
  web production 0
  say "Mirroring staging's /napkin-web into production's"
  datasync_run "$(task_arn "$PRODUCTION-from-staging")"
  say "Starting production web: its first request per tenant rebuilds the catalog and slims once"
  web production 1
}

rollback_workspaces() {
  local task
  task=$(task_arn "$PRODUCTION-to-staging")
  [ "$task" != "None" ] || die "apply infra/envs/production with rollback_copy = true first"
  say "Stopping both webs"
  web production 0
  web staging 0
  say "Making production's documents whole (staging's build cannot read slim ones)"
  echo "Run the re-embed as a one-off task with production web's task definition:"
  echo "  aws ecs run-task --cluster $PRODUCTION --launch-type FARGATE --task-definition <web's> \\"
  echo "    --overrides '{\"containerOverrides\":[{\"name\":\"web\",\"command\":[\"re-embed\",\"--apply\"]}]}' \\"
  echo "    --network-configuration <web's subnets and security group>"
  read -r -p "Type 're-embedded' once it printed no failures: " ok
  [ "$ok" = "re-embedded" ] || die "stopped before copying back"
  say "Mirroring production's /napkin-web onto staging's"
  datasync_run "$task"
  web staging 1
  echo "Now point studio.napkin.ie back at staging (infra/README.md)."
}

case "${1:-}" in
  counts) counts "${2:-}" ;;
  layers) layers ;;
  qdrant) qdrant ;;
  workspaces) workspaces ;;
  all) layers; qdrant; workspaces; counts ;;
  web) web "${2:-}" "${3:-}" ;;
  rollback-workspaces) rollback_workspaces ;;
  *) sed -n '2,25p' "$0"; exit 2 ;;
esac
