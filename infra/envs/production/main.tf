# Production (features/production-environment, owner 2026-12-10): staging's
# stack with UAT's settings, in the same account, on 10.42.0.0/16. People reach
# it at studio.napkin.ie once the CNAME moves here at the cutover; until then
# only staging's copy of their data is copied in, to rehearse.
#
# Napkin's data plane, stage 1: the stores the knowledge layers and the RAG
# need, before any service that uses them.
#
#   network   VPC, private subnets, one NAT, S3 endpoint, napkin.internal
#   kms       one customer key for everything at rest
#   aurora    the knowledge layers' cluster — Postgres, pauses when idle
#   rag       the RAG host: a shared read-only house store + one learnings
#             store per agency, each its own Qdrant, disk and key (S8)
#   databases napkin_category + napkin_agency_<slug> in the cluster (S3)
#   storage   S3: corpus (ingestion input), blobs, backups
#   admin     an SSM-only host to run migrations, ingestion and psql
#   identity  the Cognito user pool people sign in with (user@agency)
#   services  stage 2: ECS Fargate (napkin-web behind a load balancer, the
#             middleware on a private address), ECR, EFS, the deploy role
#
# Services (web, middleware, layers, retrieval) come in stage 2 and join the
# `data_clients` security group to reach Aurora and Qdrant.

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.0" }
    random = { source = "hashicorp/random", version = "~> 3.6" }
  }
  # Partial configuration: `terraform init -backend-config=backend.hcl`.
  backend "s3" {}
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { Project = "napkin", Env = var.env, ManagedBy = "terraform" }
  }
}

data "aws_caller_identity" "me" {}

locals {
  name = "napkin-${var.env}"
}

# Who can sign in: accounts `user@agency`, made by an admin (scripts/create-users.sh).
module "identity" {
  source      = "../../modules/identity"
  name        = local.name
  kms_key_arn = aws_kms_key.data.arn
  # napkin-production/web/claim-secret: people on the People list (copied from
  # staging) sign in once with a blank password and choose their own
  # (features/uat-password-sign-in.clan); temporary passwords last 90 days.
  claim_secret                     = true
  temporary_password_validity_days = 90
}

# HTTPS for studio.napkin.ie. The validation record is already at Blacknight
# (staging's certificate), so this is issued with no DNS change; the apply
# waits for it before the load balancer's listener is made.
resource "aws_acm_certificate" "studio" {
  domain_name       = var.studio_domain
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_acm_certificate_validation" "studio" {
  certificate_arn         = aws_acm_certificate.studio.arn
  validation_record_fqdns = [for o in aws_acm_certificate.studio.domain_validation_options : o.resource_record_name]
}

module "network" {
  source = "../../modules/network"
  name   = local.name
  region = var.region
  cidr   = var.vpc_cidr
}

resource "aws_kms_key" "data" {
  description             = "${local.name}: data at rest (Aurora, Qdrant volume, S3, secrets)"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_kms_alias" "data" {
  name          = "alias/${local.name}-data"
  target_key_id = aws_kms_key.data.key_id
}

# Membership in this group is what grants network access to Aurora and Qdrant.
# It has no rules of its own; the stores' groups reference it.
resource "aws_security_group" "data_clients" {
  name        = "${local.name}-data-clients"
  description = "Members may reach Aurora (5432) and Qdrant (6333/6334)"
  vpc_id      = module.network.vpc_id
}

module "storage" {
  source      = "../../modules/storage"
  name        = local.name
  account_id  = data.aws_caller_identity.me.account_id
  kms_key_arn = aws_kms_key.data.arn
}

module "aurora" {
  source                   = "../../modules/aurora"
  name                     = local.name
  vpc_id                   = module.network.vpc_id
  subnet_ids               = module.network.private_subnet_ids
  client_security_group_id = aws_security_group.data_clients.id
  kms_key_arn              = aws_kms_key.data.arn
  engine_version           = var.aurora_engine_version
  min_acu                  = var.aurora_min_acu
  max_acu                  = var.aurora_max_acu
  seconds_until_auto_pause = var.aurora_seconds_until_auto_pause
  deletion_protection      = var.deletion_protection
}

resource "aws_route53_record" "db" {
  zone_id = module.network.internal_zone_id
  name    = "db.${module.network.internal_domain}"
  type    = "CNAME"
  ttl     = 60
  records = [module.aurora.endpoint]
}

module "rag" {
  source                   = "../../modules/rag-host"
  name                     = local.name
  region                   = var.region
  vpc_id                   = module.network.vpc_id
  subnet_id                = module.network.private_subnet_ids[0]
  client_security_group_id = aws_security_group.data_clients.id
  kms_key_arn              = aws_kms_key.data.arn
  internal_zone_id         = module.network.internal_zone_id
  internal_domain          = module.network.internal_domain
  instance_type            = var.rag_instance_type
  qdrant_version           = var.qdrant_version
  house_volume_gb          = var.house_volume_gb
  agencies                 = var.agencies
}

# S3: the shared category database and one database per agency, in the cluster.
# Retired agencies keep their database until it is dropped by hand
# (offboarding, infra/README.md).
module "databases" {
  source            = "../../modules/tenant-databases"
  name              = local.name
  agencies          = keys(var.agencies)
  host              = module.aurora.endpoint
  port              = module.aurora.port
  master_secret_arn = module.aurora.master_secret_arn
  kms_key_arn       = aws_kms_key.data.arn
}

# provision-databases.sh as an SSM document, so it runs on the admin host with
# one `aws ssm send-command` and nobody copies scripts around.
resource "aws_ssm_document" "provision_databases" {
  name            = "${local.name}-provision-databases"
  document_type   = "Command"
  document_format = "JSON"
  content = jsonencode({
    schemaVersion = "2.2"
    description   = "Create napkin_category and the per-agency databases and roles"
    mainSteps = [{
      action = "aws:runShellScript"
      name   = "provision"
      inputs = {
        runCommand = concat(
          ["set -- ${local.name}"],
          split("\n", file("${path.module}/../../scripts/provision-databases.sh")),
        )
      }
    }]
  })
}

# Claude through Amazon Bedrock (peripherals.md §1.3a): the middleware and the
# seeding job sign their calls with their role. One policy, attached to the
# admin host now (it runs seeding) and to the stage 2 services later.
#
#   runtime (default)  bedrock:InvokeModel on the Claude inference profiles in
#                      this region (eu. and global.) and on the Claude models
#                      they route to, in any region (global. can land anywhere;
#                      its models have no region in their ARN)
#   mantle (option)    bedrock-mantle:CreateInference; no per-model resource type
#                      in IAM yet, so the request region is the limit
#
# Model access itself is a Marketplace agreement per model, accepted once per
# account (infra/README.md).
resource "aws_iam_policy" "model_invoke" {
  name        = "${local.name}-model-invoke"
  description = "Call Claude on Amazon Bedrock from ${var.region}"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "ClaudeInferenceProfiles"
        Effect = "Allow"
        Action = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream", "bedrock:GetInferenceProfile"]
        Resource = [
          "arn:aws:bedrock:${var.region}:${data.aws_caller_identity.me.account_id}:inference-profile/eu.anthropic.claude-*",
          "arn:aws:bedrock:${var.region}:${data.aws_caller_identity.me.account_id}:inference-profile/global.anthropic.claude-*",
        ]
      },
      {
        Sid      = "ClaudeModelsBehindTheProfiles"
        Effect   = "Allow"
        Action   = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
        Resource = ["arn:aws:bedrock:*::foundation-model/anthropic.claude-*", "arn:aws:bedrock:::foundation-model/anthropic.claude-*"]
      },
      {
        Sid       = "ClaudeOnMantle"
        Effect    = "Allow"
        Action    = "bedrock-mantle:CreateInference"
        Resource  = "*"
        Condition = { StringEquals = { "aws:RequestedRegion" = var.region } }
      },
    ]
  })
}

module "admin" {
  source                   = "../../modules/admin-host"
  name                     = local.name
  vpc_id                   = module.network.vpc_id
  vpc_cidr                 = module.network.vpc_cidr
  subnet_id                = module.network.private_subnet_ids[0]
  extra_security_group_ids = [aws_security_group.data_clients.id]
  secret_arns = concat(
    [module.aurora.master_secret_arn],
    module.rag.store_secret_arns,
    values(module.databases.secret_arns),
  )
  parameter_arns    = [module.databases.list_parameter_arn]
  kms_key_arn       = aws_kms_key.data.arn
  corpus_bucket_arn = module.storage.bucket_arns["corpus"]
  policy_arns       = { model_invoke = aws_iam_policy.model_invoke.arn }
}

# Two account-wide budgets (see variables.tf). Staging's already watch this
# account, so production leaves budget_emails empty unless the owner sets its own.
# Account-wide: a tag filter would
# read $0 until the Env tag is activated for cost allocation in Billing, which
# is exactly when an alert is needed most.
locals {
  budgets = length(var.budget_emails) == 0 ? {} : {
    burn = { limit = var.monthly_budget_usd, include_credit = false }
    card = { limit = var.monthly_card_budget_usd, include_credit = true }
  }
}

resource "aws_budgets_budget" "monthly" {
  for_each     = local.budgets
  name         = "${local.name}-monthly-${each.key}"
  budget_type  = "COST"
  limit_amount = tostring(each.value.limit)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  # include_credit = true: credits count against the cost, so this reads what
  # the card pays. false: the gross cost, what the credits are paying for.
  cost_types {
    include_credit = each.value.include_credit
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = var.budget_emails
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = var.budget_emails
  }
}

# Stage 2: the services the pipeline deploys (napkin-web, the middleware).
module "services" {
  source                         = "../../modules/services"
  name                           = local.name
  region                         = var.region
  vpc_id                         = module.network.vpc_id
  public_subnet_ids              = module.network.public_subnet_ids
  private_subnet_ids             = module.network.private_subnet_ids
  data_clients_security_group_id = aws_security_group.data_clients.id
  kms_key_arn                    = aws_kms_key.data.arn
  session_secret_arn             = module.identity.session_secret_arn
  cognito_client_id              = module.identity.client_id
  # Passwords from day one (owner, 2026-12-10): user@agency and a password from
  # the user pool, with the People list as the gate (features/uat-password-sign-in.clan).
  web_auth         = "cognito"
  web_people_list  = true
  claim_secret_arn = module.identity.claim_secret_arn
  # The dogfood build, as on staging: the testers move here with their consent
  # (features/dogfood-telemetry.clan). Open question in features/production-environment.
  web_dogfood = true
  # The Production Tool at /production (features/os-sign-in.clan): the
  # hackathon relay, shared with staging and UAT, and the key napkin-web signs
  # each call to it with. Set in terraform.tfvars before the first apply.
  production_relay_url        = var.production_relay_url
  production_relay_secret_arn = var.production_relay_secret_arn
  production_service_key_arn  = var.production_service_key_arn
  production_upload_origin    = var.production_upload_origin
  production_media_base       = var.production_media_base
  # Daily AWS Backup of web's EFS, 35 days (features/production-in-library)
  backup_enabled = true
  # The middleware's run log beside the record (features/dogfood-log-quality.clan),
  # with what every model call and search saw, so a brief can be traced claim
  # by claim (owner, 2026-10-19; features/brief-fact-provenance.clan). Napkin
  # accounts only read it, and the dogfood purge empties it. As on staging.
  middleware_runlog        = true
  middleware_runlog_bodies = true
  github_repository        = var.github_repository
  github_repository_ids    = var.github_repository_ids
  github_oidc_provider_arn = var.github_oidc_provider_arn
  # The deploy role trusts main only (the module's default): production builds main.
  certificate_arn  = aws_acm_certificate_validation.studio.certificate_arn
  https            = true
  middleware_count = var.middleware_count
  # The Deck Maker engine beside the middleware, and its paid pictures capped per deck.
  deck_enabled        = var.deck_enabled
  deck_images         = var.deck_images
  deck_images_max_usd = var.deck_images_max_usd
  deck_secrets        = var.deck_images ? { RUNWAYML_API_SECRET = data.aws_secretsmanager_secret.runway[0].arn } : {}
  # Ideation's store on EFS, so a deploy keeps each document's ledger, caps and stages.
  territory_enabled      = var.territory_enabled
  ideation_fable_project = var.ideation_fable_project
  middleware_env = merge({
    NAPKIN_RESEARCH_WEB = "tavily" # Tavily, Nova grounding when it fails (server/napkin/websearch.py)
    # Until the middleware takes its scope from the signed-in person's agency,
    # it works as our own test tenant, whose database exists (agencies.sandbox).
    NAPKIN_DEV_ORG      = "org/sandbox"
    NAPKIN_MODEL_ROUTES = "/srv/napkin/server/model-routes.json"
    # As the local stack runs it (napkin-os-wt/stack/start-integrate.sh)
    # Decided 2026-12-04 by blind tests; a person applies Terraform.
    NAPKIN_BRIEF_JUDGE        = "review"
    NAPKIN_BRIEF_RESEARCH_MAX = "6"
    # Ideation's Claude spend over a document's whole life (engine/territory/spend.py; the engine's
    # default is 3.00). Owner, 2026-12-10: 8.00, from UAT's documents (median 2.18, most 6.87).
    NAPKIN_TERRITORY_MAX_USD = var.ideation_max_usd
    }, var.territory_images ? {
    # Ideation's Make pictures, for the greenlit campaigns only, capped per document.
    NAPKIN_TERRITORY_IMAGES         = "1"
    NAPKIN_TERRITORY_IMAGES_MAX_USD = "2.00"
  } : {})
  # The knowledge layers, in process (pg.py): the shared category database and
  # each agency's own. Each secret is the JSON the database module wrote.
  middleware_secrets = merge({
    NAPKIN_TAVILY_API_KEY = aws_secretsmanager_secret.tavily.arn
    NAPKIN_JEV_API_KEY    = aws_secretsmanager_secret.jev.arn
    NAPKIN_LAYERS_DSN     = module.databases.secret_arns["napkin_category"]
    }, {
    for slug in keys(var.agencies) :
    "NAPKIN_LAYERS_AGENCY_DSN_${upper(replace(slug, "-", "_"))}" => module.databases.secret_arns["napkin_agency_${replace(slug, "-", "_")}"]
  }, var.territory_images ? { RUNWAYML_API_SECRET = data.aws_secretsmanager_secret.runway[0].arn } : {})
}

# The Runway key the pictures use: the relay's own secret, found by name (no second copy).
data "aws_secretsmanager_secret" "runway" {
  count = var.territory_images || var.deck_images ? 1 : 0
  name  = var.runway_secret_name
}

# jev (TypeSafe), the checker research, asks and briefs rely on. Value put by hand:
#   aws secretsmanager put-secret-value --secret-id napkin-production/research/jev-api-key --secret-string ...
# Production's own key, not staging's (owner, 2026-12-10).
resource "aws_secretsmanager_secret" "jev" {
  name       = "${local.name}/research/jev-api-key"
  kms_key_id = aws_kms_key.data.arn
}

# Research's web search. Its value is put by hand, never in Terraform state:
#   aws secretsmanager put-secret-value --secret-id napkin-production/research/tavily-api-key --secret-string tvly-...
# Production's own key, not staging's (owner, 2026-12-10).
resource "aws_secretsmanager_secret" "tavily" {
  name       = "${local.name}/research/tavily-api-key"
  kms_key_id = aws_kms_key.data.arn
}
