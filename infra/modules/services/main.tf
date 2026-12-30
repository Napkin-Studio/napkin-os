# Stage 2: the services. ECS Fargate runs napkin-web (the studio) behind a
# public load balancer and the middleware on a private address; the images
# come from ECR, pushed by the GitHub pipeline through an OIDC role (no keys
# stored in GitHub). napkin-web keeps its workspaces on EFS.
#
# The pipeline owns the running revision: it registers a new task definition
# per build and points the service at it, so Terraform ignores the service's
# task definition after creating it.

terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
}

data "aws_caller_identity" "me" {}

locals {
  apps             = toset(concat(["web", "middleware"], var.deck_enabled ? ["deck"] : []))
  https            = var.certificate_arn != ""
  ns               = "svc.${var.name}"
  mw_port          = 8798                                                      # the middleware refuses 8080 (local development keeps it for napkin-web)
  mw_url           = "http://middleware.${local.ns}:${local.mw_port}/v1/tasks" # the endpoint, as workspace.yaml names it
  deck_secret_arns = var.deck_images ? var.deck_secrets : {}
}

# ── images ────────────────────────────────────────────────────────────────────

resource "aws_ecr_repository" "app" {
  for_each             = local.apps
  name                 = "${var.name}/${each.key}"
  image_tag_mutability = "MUTABLE"
  force_delete         = false
  image_scanning_configuration {
    scan_on_push = true
  }
  encryption_configuration {
    encryption_type = "AES256"
  }
}

resource "aws_ecr_lifecycle_policy" "app" {
  for_each   = local.apps
  repository = aws_ecr_repository.app[each.key].name
  policy = jsonencode({ rules = [{
    rulePriority = 1, description = "keep the last 30 images"
    selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 30 }
    action       = { type = "expire" }
  }] })
}

# ── cluster, logs ─────────────────────────────────────────────────────────────

resource "aws_ecs_cluster" "this" {
  name = var.name
}

# Spot runs the same tasks for about a third of the price; AWS may reclaim one
# with two minutes' warning, and the service starts another.
resource "aws_ecs_cluster_capacity_providers" "this" {
  cluster_name       = aws_ecs_cluster.this.name
  capacity_providers = ["FARGATE", "FARGATE_SPOT"]
}

locals {
  capacity = var.spot ? "FARGATE_SPOT" : "FARGATE"
}

resource "aws_cloudwatch_log_group" "app" {
  for_each          = local.apps
  name              = "/napkin/${var.name}/${each.key}"
  retention_in_days = 30
}

# ── roles ─────────────────────────────────────────────────────────────────────

data "aws_iam_policy_document" "ecs_tasks" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Starts the containers: pulls the images, writes the logs, reads the secrets.
resource "aws_iam_role" "execution" {
  name               = "${var.name}-ecs-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "execution_secrets" {
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = concat([var.session_secret_arn], values(var.middleware_secrets), values(local.deck_secret_arns), local.production_secret_arns, local.claim_secret_arns, local.usage_secret_arns, local.stripe_secret_arns)
  }
  statement {
    actions   = ["kms:Decrypt"]
    resources = concat([var.kms_key_arn], var.extra_kms_key_arns)
  }
}

resource "aws_iam_role_policy" "execution_secrets" {
  name   = "secrets"
  role   = aws_iam_role.execution.id
  policy = data.aws_iam_policy_document.execution_secrets.json
}

# What napkin-web itself may do: its workspaces on EFS.
resource "aws_iam_role" "web" {
  name               = "${var.name}-web"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks.json
}

data "aws_iam_policy_document" "web" {
  statement {
    actions   = ["elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite"]
    resources = [aws_efs_file_system.web.arn]
  }
  # Welcome emails (features/welcome-invites.clan): make an account and set its
  # first-sign-in or chosen password, in this pool only.
  dynamic "statement" {
    for_each = var.web_invites ? [1] : []
    content {
      actions   = ["cognito-idp:AdminCreateUser", "cognito-idp:AdminSetUserPassword"]
      resources = [var.cognito_user_pool_arn]
    }
  }
  # ...and send them, as this one identity only.
  dynamic "statement" {
    for_each = var.web_invites ? [1] : []
    content {
      actions   = ["ses:SendEmail", "ses:SendRawEmail"]
      resources = [var.web_mail_identity_arn]
    }
  }
}

resource "aws_iam_role_policy" "web" {
  name   = "efs"
  role   = aws_iam_role.web.id
  policy = data.aws_iam_policy_document.web.json
}

# What the middleware itself may do: call Claude on Bedrock.
resource "aws_iam_role" "middleware" {
  name               = "${var.name}-middleware"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks.json
}

data "aws_iam_policy_document" "middleware" {
  statement {
    actions = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
    resources = [
      "arn:aws:bedrock:*::foundation-model/anthropic.claude-*",
      "arn:aws:bedrock:*:${data.aws_caller_identity.me.account_id}:inference-profile/*anthropic.claude-*",
      # A call that names a Bedrock project needs InvokeModel on the project too: Ideation's Fable calls name one
      # (ideation_fable_project, features/ideation-fable-consent.clan).
      "arn:aws:bedrock:${var.region}:${data.aws_caller_identity.me.account_id}:project/*",
    ]
  }
  # Research's failover: Nova 2 Lite with web grounding, on its US profile only
  # (the only place grounding runs). The query text is all that goes there.
  statement {
    actions = ["bedrock:InvokeModel"]
    resources = [
      "arn:aws:bedrock:us-*::foundation-model/amazon.nova-2-lite-*",
      "arn:aws:bedrock:us-*:${data.aws_caller_identity.me.account_id}:inference-profile/us.amazon.nova-2-lite-*",
    ]
  }
  statement {
    actions   = ["bedrock:InvokeTool"]
    resources = ["arn:aws:bedrock::${data.aws_caller_identity.me.account_id}:system-tool/amazon.nova_grounding"]
  }
  # The run log: through its own access point only, never web's workspaces.
  dynamic "statement" {
    for_each = var.middleware_runlog ? [1] : []
    content {
      actions   = ["elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite"]
      resources = [aws_efs_file_system.web.arn]
      condition {
        test     = "StringEquals"
        variable = "elasticfilesystem:AccessPointArn"
        values   = [aws_efs_access_point.runlog[0].arn]
      }
    }
  }
  # The deck engine's run cache: through its own access point only.
  dynamic "statement" {
    for_each = var.deck_enabled ? [1] : []
    content {
      actions   = ["elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite"]
      resources = [aws_efs_file_system.web.arn]
      condition {
        test     = "StringEquals"
        variable = "elasticfilesystem:AccessPointArn"
        values   = [aws_efs_access_point.deck[0].arn]
      }
    }
  }
  # The Territories store: through its own access point only.
  dynamic "statement" {
    for_each = var.territory_enabled ? [1] : []
    content {
      actions   = ["elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite"]
      resources = [aws_efs_file_system.web.arn]
      condition {
        test     = "StringEquals"
        variable = "elasticfilesystem:AccessPointArn"
        values   = [aws_efs_access_point.territory[0].arn]
      }
    }
  }
}

resource "aws_iam_role_policy" "middleware" {
  name   = "bedrock"
  role   = aws_iam_role.middleware.id
  policy = data.aws_iam_policy_document.middleware.json
}

# ── network ───────────────────────────────────────────────────────────────────

resource "aws_security_group" "alb" {
  name        = "${var.name}-alb"
  description = "The public load balancer"
  vpc_id      = var.vpc_id
  ingress {
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "web" {
  name        = "${var.name}-web"
  description = "napkin-web tasks: reached by the load balancer only"
  vpc_id      = var.vpc_id
  ingress {
    from_port       = 8080
    to_port         = 8080
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "middleware" {
  name        = "${var.name}-middleware"
  description = "Middleware tasks: reached by napkin-web only"
  vpc_id      = var.vpc_id
  ingress {
    from_port       = local.mw_port
    to_port         = local.mw_port
    protocol        = "tcp"
    security_groups = [aws_security_group.web.id]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_service_discovery_private_dns_namespace" "svc" {
  name = local.ns
  vpc  = var.vpc_id
}

resource "aws_service_discovery_service" "middleware" {
  name = "middleware"
  dns_config {
    namespace_id = aws_service_discovery_private_dns_namespace.svc.id
    dns_records {
      type = "A"
      ttl  = 10
    }
  }
}

# ── napkin-web's workspaces ───────────────────────────────────────────────────

resource "aws_efs_file_system" "web" {
  creation_token  = "${var.name}-web"
  encrypted       = true
  kms_key_id      = var.kms_key_arn
  throughput_mode = "elastic"
  tags            = { Name = "${var.name}-web" }
}

resource "aws_security_group" "efs" {
  name        = "${var.name}-efs"
  description = "napkin-web workspaces: NFS from web tasks"
  vpc_id      = var.vpc_id
  ingress {
    from_port       = 2049
    to_port         = 2049
    protocol        = "tcp"
    security_groups = concat([aws_security_group.web.id], var.middleware_runlog || var.deck_enabled || var.territory_enabled ? [aws_security_group.middleware.id] : [])
  }
}

resource "aws_efs_mount_target" "web" {
  count           = length(var.private_subnet_ids)
  file_system_id  = aws_efs_file_system.web.id
  subnet_id       = var.private_subnet_ids[count.index]
  security_groups = [aws_security_group.efs.id]
}

resource "aws_efs_access_point" "web" {
  file_system_id = aws_efs_file_system.web.id
  posix_user {
    uid = 10001
    gid = 10001
  }
  root_directory {
    path = "/napkin-web"
    creation_info {
      owner_uid   = 10001
      owner_gid   = 10001
      permissions = "750"
    }
  }
}

# The middleware's run log, inside web's /data (/data/_runlog there), so
# napkin-web serves it to napkin accounts and its dogfood purge empties it.
# Same POSIX user as web: web reads and deletes what the middleware writes.
resource "aws_efs_access_point" "runlog" {
  count          = var.middleware_runlog ? 1 : 0
  file_system_id = aws_efs_file_system.web.id
  posix_user {
    uid = 10001
    gid = 10001
  }
  root_directory {
    path = "/napkin-web/_runlog"
    creation_info {
      owner_uid   = 10001
      owner_gid   = 10001
      permissions = "750"
    }
  }
}

# The deck engine's run cache (NAPKIN_DECK_DATA): the stage files a run resumes from, so a restarted task
# does not make a person pay for the same stages twice. At the file system's own /deck, outside web's
# /data, so napkin-web neither serves nor purges it. Same POSIX user as the image's `napkin`.
resource "aws_efs_access_point" "deck" {
  count          = var.deck_enabled ? 1 : 0
  file_system_id = aws_efs_file_system.web.id
  posix_user {
    uid = 10001
    gid = 10001
  }
  root_directory {
    path = "/deck"
    creation_info {
      owner_uid   = 10001
      owner_gid   = 10001
      permissions = "750"
    }
  }
}

# The Territories store (NAPKIN_TERRITORY_DATA, features/territories-cloud.clan): per document, the spend ledger
# and caps, the run's stages, look-up notes, the pictures ledger (the guard against paying twice) and held
# pictures, so a deploy or restart neither loses them nor makes a person pay again. At the file system's own
# /territory, outside web's /data. Same POSIX user as the middleware image's `napkin`.
resource "aws_efs_access_point" "territory" {
  count          = var.territory_enabled ? 1 : 0
  file_system_id = aws_efs_file_system.web.id
  posix_user {
    uid = 10001
    gid = 10001
  }
  root_directory {
    path = "/territory"
    creation_info {
      owner_uid   = 10001
      owner_gid   = 10001
      permissions = "750"
    }
  }
}

# ── the load balancer ─────────────────────────────────────────────────────────

resource "aws_lb" "web" {
  name               = "${var.name}-web"
  load_balancer_type = "application"
  subnets            = var.public_subnet_ids
  security_groups    = [aws_security_group.alb.id]
  idle_timeout       = 300 # the studio holds an event stream open
}

resource "aws_lb_target_group" "web" {
  name        = "${var.name}-web"
  port        = 8080
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = var.vpc_id
  health_check {
    path    = "/api/healthz"
    matcher = "200"
  }
  # app frames' tokens live in one task's memory: a person stays on one task
  stickiness {
    type            = "lb_cookie"
    cookie_duration = 43200
  }
  deregistration_delay = 30
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.web.arn
  port              = 80
  protocol          = "HTTP"
  dynamic "default_action" {
    for_each = local.https ? [1] : []
    content {
      type = "redirect"
      redirect {
        port        = "443"
        protocol    = "HTTPS"
        status_code = "HTTP_301"
      }
    }
  }
  dynamic "default_action" {
    for_each = local.https ? [] : [1]
    content {
      type             = "forward"
      target_group_arn = aws_lb_target_group.web.arn
    }
  }
}

resource "aws_lb_listener" "https" {
  count             = local.https ? 1 : 0
  load_balancer_arn = aws_lb.web.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.web.arn
  }
}

# ── task definitions (the pipeline registers new revisions) ───────────────────

locals {
  # Sign-in: the Cognito pool (passwords), or the roster the image carries
  # (/srv/napkin/accounts.tsv, from infra/scripts/accounts.napkin.tsv; no passwords).
  web_auth_env = var.web_auth == "roster" ? [
    { name = "NAPKIN_AUTH", value = "roster" },
    { name = "NAPKIN_AUTH_ROSTER", value = "/srv/napkin/accounts.tsv" },
    ] : [
    { name = "NAPKIN_AUTH", value = "cognito" },
    { name = "NAPKIN_COGNITO_REGION", value = var.region },
    { name = "NAPKIN_COGNITO_CLIENT_ID", value = var.cognito_client_id },
  ]
  # Passwords with the People list kept as the gate: the same roster file seeds
  # the list once (features/uat-password-sign-in.clan). Empty unless asked for.
  web_people_list = var.web_auth == "cognito" && var.web_people_list
  web_people_env  = local.web_people_list ? [{ name = "NAPKIN_AUTH_ROSTER", value = "/srv/napkin/accounts.tsv" }] : []
  web_claim       = local.web_people_list # known at plan; claim_secret_arn is required with the list
  web_environment = concat(
    [{ name = "PORT", value = "8080" }],
    local.web_auth_env,
    local.web_people_env,
    # welcome emails and password links (features/welcome-invites.clan)
    var.web_invites ? [
      { name = "NAPKIN_COGNITO_POOL_ID", value = var.cognito_user_pool_id },
      { name = "NAPKIN_MAIL_FROM", value = var.web_mail_from },
      { name = "NAPKIN_STUDIO_URL", value = local.studio_url },
    ] : [],
    # the pages Stripe returns a buyer to (with invites on, the line above already says it)
    local.stripe && !var.web_invites ? [{ name = "NAPKIN_STUDIO_URL", value = local.studio_url }] : [],
    [
      { name = "NAPKIN_PROXY_MIDDLEWARE_URL", value = local.mw_url },
      { name = "NAPKIN_AGENT_CAP", value = "400" }, # task submissions per agency per server start (meter.rs)
    ],
    local.https ? [{ name = "NAPKIN_WEB_SECURE_COOKIE", value = "1" }] : [],
    # the dogfood record, on the task's EFS under /data/_dogfood
    var.web_dogfood ? [{ name = "NAPKIN_DOGFOOD", value = "1" }] : [],
    # The Production Tool at /production, proxied to its relay (features/os-sign-in.clan)
    local.production ? [{ name = "NAPKIN_PRODUCTION_RELAY_URL", value = var.production_relay_url }] : [],
    # the browser PUTs upload bytes straight to S3 on the relay's presigned links (owner, 2026-11-23)
    var.production_upload_origin != "" ? [{ name = "NAPKIN_PRODUCTION_UPLOAD_ORIGIN", value = var.production_upload_origin }] : [],
    var.production_media_base != "" ? [{ name = "NAPKIN_PRODUCTION_MEDIA_BASE", value = var.production_media_base }] : [],
  )
  production             = var.production_relay_url != ""
  production_secret_arns = local.production ? [var.production_relay_secret_arn, var.production_service_key_arn] : []
  claim_secret_arns      = local.web_claim ? [var.claim_secret_arn] : []
  usage                  = var.usage_caps # known at plan; usage_key_arn is required with it
  usage_secret_arns      = local.usage ? [var.usage_key_arn] : []
  # Nap Credits card recharge (features/nap-credits.clan): on only when both Stripe secrets are named
  stripe             = var.stripe_secret_key_arn != "" && var.stripe_webhook_secret_arn != ""
  stripe_secret_arns = local.stripe ? [var.stripe_secret_key_arn, var.stripe_webhook_secret_arn] : []
  # where napkin-web answers: the welcome links, and the middleware's spend reports
  studio_url = var.web_studio_url != "" ? var.web_studio_url : "${var.certificate_arn != "" ? "https" : "http"}://${aws_lb.web.dns_name}"
  web_secrets = concat(
    [{ name = "NAPKIN_SESSION_SECRET", valueFrom = var.session_secret_arn }],
    # derives the first-sign-in temporary passwords of people already on the list
    local.web_claim ? [{ name = "NAPKIN_CLAIM_SECRET", valueFrom = var.claim_secret_arn }] : [],
    # the key napkin-web signs the Deck's read-only picture pass with (X-Napkin-Identity, aud assets)
    local.production ? [{ name = "NAPKIN_PRODUCTION_RELAY_SECRET", valueFrom = var.production_relay_secret_arn }] : [],
    # napkin-web's credential for every other relay call: bearer plus the signed user claim
    local.production ? [{ name = "NAPKIN_PRODUCTION_SERVICE_KEY", valueFrom = var.production_service_key_arn }] : [],
    # spend caps: signs who each middleware request is for; checks the middleware's spend reports
    local.usage ? [{ name = "NAPKIN_USAGE_KEY", valueFrom = var.usage_key_arn }] : [],
    # Nap Credits card recharge: Stripe's secret key and the webhook's signing secret
    local.stripe ? [
      { name = "NAPKIN_STRIPE_SECRET_KEY", valueFrom = var.stripe_secret_key_arn },
      { name = "NAPKIN_STRIPE_WEBHOOK_SECRET", valueFrom = var.stripe_webhook_secret_arn },
    ] : [],
  )
}

resource "aws_ecs_task_definition" "web" {
  family                   = "${var.name}-web"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.web_cpu
  memory                   = var.web_memory # headless Chromium renders the PDF exports
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.web.arn
  volume {
    name = "data"
    efs_volume_configuration {
      file_system_id     = aws_efs_file_system.web.id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = aws_efs_access_point.web.id
        iam             = "ENABLED"
      }
    }
  }
  container_definitions = jsonencode([{
    name         = "web"
    image        = "${aws_ecr_repository.app["web"].repository_url}:bootstrap"
    essential    = true
    portMappings = [{ containerPort = 8080, protocol = "tcp" }]
    mountPoints  = [{ sourceVolume = "data", containerPath = "/data" }]
    environment  = local.web_environment
    secrets      = local.web_secrets
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.app["web"].name
        awslogs-region        = var.region
        awslogs-stream-prefix = "web"
      }
    }
  }])
}

locals {
  runlog_dir    = "/runlog"
  territory_dir = "/territory"
  # The deck engine needs room beside the middleware: 2 vCPU and 4 GB when it runs (the middleware keeps its 1 vCPU / 2 GB share).
  middleware_cpu     = var.deck_enabled ? 2048 : 1024
  middleware_memory  = var.deck_enabled ? 4096 : 2048
  deck_dir           = "/data"
  deck_port          = 8793
  middleware_secrets = merge(var.middleware_secrets, local.usage ? { NAPKIN_USAGE_KEY = var.usage_key_arn } : {})
  middleware_environment = merge({
    NAPKIN_HOST         = "0.0.0.0"
    NAPKIN_PORT         = tostring(local.mw_port)
    NAPKIN_MODEL_API    = "bedrock"
    NAPKIN_MODEL_REGION = var.region
    }, var.middleware_runlog ? { NAPKIN_RUNLOG_DIR = local.runlog_dir } : {},
    var.middleware_runlog_bodies ? { NAPKIN_RUNLOG_BODIES = "1" } : {},
    # each job's spend goes back to napkin-web (features/spend-caps.clan)
    local.usage ? { NAPKIN_USAGE_URL = local.studio_url } : {},
    # The deck engine is a second container of this task: the containers share one network namespace.
    var.deck_enabled ? { NAPKIN_DECK_ENGINE_URL = "http://127.0.0.1:${local.deck_port}" } : {},
    var.territory_enabled ? { NAPKIN_TERRITORY_DATA = local.territory_dir } : {},
    # Ideation's Fable calls for clients who agreed run in this Bedrock project (aws_review retention); unset, they fall back to Opus.
    var.ideation_fable_project != "" ? { NAPKIN_IDEATION_FABLE_PROJECT = var.ideation_fable_project } : {},
  var.middleware_env)
  middleware_mounts = concat(
    var.middleware_runlog ? [{ sourceVolume = "runlog", containerPath = local.runlog_dir }] : [],
    var.territory_enabled ? [{ sourceVolume = "territory", containerPath = local.territory_dir }] : [],
  )

  # The deck engine (engine/deck/Dockerfile): live (paid, capped), Claude on Bedrock with the task role. deck_render web: the
  # PowerPoint and web deck without LibreOffice (the PDF is printed by napkin-web from deck.html); auto: the image's LibreOffice
  # draws the deck, so the rendered-slide QA and the repair loop run. Pictures stay off by default; each one is checked by deck_guard.
  deck_environment = {
    NAPKIN_DECK_PORT           = tostring(local.deck_port)
    NAPKIN_DECK_DATA           = local.deck_dir
    NAPKIN_DECK_LIVE           = "1"
    NAPKIN_DECK_MAX_USD        = var.deck_max_usd
    NAPKIN_MODEL_API           = "bedrock"
    NAPKIN_MODEL_REGION        = var.region
    NAPKIN_DECK_RENDER         = var.deck_render
    NAPKIN_DECK_GUARD          = var.deck_guard
    NAPKIN_DECK_IMAGES         = var.deck_images ? "1" : "0"
    NAPKIN_DECK_IMAGES_MAX_USD = var.deck_images_max_usd
    AWS_DEFAULT_REGION         = var.region
  }
  deck_mounts = [{ sourceVolume = "deck", containerPath = local.deck_dir }]
  deck_container = var.deck_enabled ? [{
    name         = "deck"
    image        = "${aws_ecr_repository.app["deck"].repository_url}:bootstrap"
    essential    = false # a deck engine that dies (or runs out of memory) must not take the middleware down
    memory       = var.deck_memory
    portMappings = [{ containerPort = local.deck_port, protocol = "tcp" }]
    mountPoints  = local.deck_mounts
    environment  = [for k, v in local.deck_environment : { name = k, value = v }]
    secrets      = [for k, v in local.deck_secret_arns : { name = k, valueFrom = v }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.app["deck"].name
        awslogs-region        = var.region
        awslogs-stream-prefix = "deck"
      }
    }
  }] : []
}

resource "aws_ecs_task_definition" "middleware" {
  family                   = "${var.name}-middleware"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = local.middleware_cpu
  memory                   = local.middleware_memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.middleware.arn
  dynamic "volume" {
    for_each = var.middleware_runlog ? [1] : []
    content {
      name = "runlog"
      efs_volume_configuration {
        file_system_id     = aws_efs_file_system.web.id
        transit_encryption = "ENABLED"
        authorization_config {
          access_point_id = aws_efs_access_point.runlog[0].id
          iam             = "ENABLED"
        }
      }
    }
  }
  dynamic "volume" {
    for_each = var.deck_enabled ? [1] : []
    content {
      name = "deck"
      efs_volume_configuration {
        file_system_id     = aws_efs_file_system.web.id
        transit_encryption = "ENABLED"
        authorization_config {
          access_point_id = aws_efs_access_point.deck[0].id
          iam             = "ENABLED"
        }
      }
    }
  }
  dynamic "volume" {
    for_each = var.territory_enabled ? [1] : []
    content {
      name = "territory"
      efs_volume_configuration {
        file_system_id     = aws_efs_file_system.web.id
        transit_encryption = "ENABLED"
        authorization_config {
          access_point_id = aws_efs_access_point.territory[0].id
          iam             = "ENABLED"
        }
      }
    }
  }
  container_definitions = jsonencode(concat([{
    name         = "middleware"
    image        = "${aws_ecr_repository.app["middleware"].repository_url}:bootstrap"
    essential    = true
    portMappings = [{ containerPort = local.mw_port, protocol = "tcp" }]
    mountPoints  = local.middleware_mounts
    environment  = [for k, v in local.middleware_environment : { name = k, value = v }]
    secrets      = [for k, v in local.middleware_secrets : { name = k, valueFrom = v }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.app["middleware"].name
        awslogs-region        = var.region
        awslogs-stream-prefix = "middleware"
      }
    }
  }], local.deck_container))
}

# ── services ──────────────────────────────────────────────────────────────────

resource "aws_ecs_service" "web" {
  name            = "web"
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.web.arn
  desired_count   = var.web_count
  capacity_provider_strategy {
    capacity_provider = local.capacity
    weight            = 1
  }
  health_check_grace_period_seconds = 60
  enable_execute_command            = true
  network_configuration {
    subnets         = var.private_subnet_ids
    security_groups = [aws_security_group.web.id]
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.web.arn
    container_name   = "web"
    container_port   = 8080
  }
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  lifecycle {
    ignore_changes = [task_definition] # the pipeline deploys revisions
  }
  depends_on = [aws_lb_listener.http, aws_efs_mount_target.web, aws_ecs_cluster_capacity_providers.this]
}

resource "aws_ecs_service" "middleware" {
  name            = "middleware"
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.middleware.arn
  desired_count   = var.middleware_count
  capacity_provider_strategy {
    capacity_provider = local.capacity
    weight            = 1
  }
  network_configuration {
    subnets         = var.private_subnet_ids
    security_groups = [aws_security_group.middleware.id, var.data_clients_security_group_id]
  }
  service_registries {
    registry_arn = aws_service_discovery_service.middleware.arn
  }
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  lifecycle {
    ignore_changes = [task_definition]
  }
  depends_on = [aws_ecs_cluster_capacity_providers.this]
}

# ── the pipeline's way in: GitHub OIDC, the deploy_refs branches (main) ───────

resource "aws_iam_openid_connect_provider" "github" {
  count          = var.github_oidc_provider_arn == "" ? 1 : 0
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

locals {
  oidc_arn = var.github_oidc_provider_arn != "" ? var.github_oidc_provider_arn : aws_iam_openid_connect_provider.github[0].arn
}

data "aws_iam_policy_document" "deploy_trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [local.oidc_arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    # The refs in var.deploy_refs (main by default): a push to main, or a run of
    # a workflow on main. GitHub names the repository by its ids in the subject
    # (immutable subjects), by name in older repositories; either form is
    # accepted.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values = flatten([for r in compact([var.github_repository, var.github_repository_ids]) :
      [for ref in var.deploy_refs : "repo:${r}:ref:${ref}"]])
    }
  }
}

resource "aws_iam_role" "deploy" {
  name               = "${var.name}-github-deploy"
  assume_role_policy = data.aws_iam_policy_document.deploy_trust.json
}

data "aws_iam_policy_document" "deploy" {
  statement {
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }
  statement {
    actions = [
      "ecr:BatchCheckLayerAvailability", "ecr:InitiateLayerUpload", "ecr:UploadLayerPart",
      "ecr:CompleteLayerUpload", "ecr:PutImage", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer",
    ]
    resources = [for r in aws_ecr_repository.app : r.arn]
  }
  statement {
    actions   = ["ecs:DescribeTaskDefinition", "ecs:RegisterTaskDefinition"]
    resources = ["*"]
  }
  statement {
    actions   = ["ecs:UpdateService", "ecs:DescribeServices"]
    resources = [aws_ecs_service.web.id, aws_ecs_service.middleware.id]
  }
  statement {
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.execution.arn, aws_iam_role.web.arn, aws_iam_role.middleware.arn]
  }
}

resource "aws_iam_role_policy" "deploy" {
  name   = "deploy"
  role   = aws_iam_role.deploy.id
  policy = data.aws_iam_policy_document.deploy.json
}
