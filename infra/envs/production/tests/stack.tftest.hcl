# The whole production stack planned against mocked providers: catches AWS-side
# argument rules (names, descriptions, enums) without an account, and pins every
# setting production must carry (features/production-environment), so none is
# lost on the way as staging's were on 2026-10-05.
#   cd infra/envs/production && terraform init -backend=false && terraform test

mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["eu-west-1a", "eu-west-1b", "eu-west-1c"] }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "111111111111" }
  }
  # a policy document plans as a JSON policy, as the real one renders
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  # the relay's Runway key, found by name
  mock_data "aws_secretsmanager_secret" {
    defaults = {
      arn  = "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-hackathon/RUNWAY_API_KEY-r"
      name = "napkin-hackathon/RUNWAY_API_KEY"
    }
  }
  # staging's pieces the copy reads (migration.tf)
  mock_data "aws_vpc" {
    defaults = { id = "vpc-staging" }
  }
  mock_data "aws_subnets" {
    defaults = { ids = ["subnet-b", "subnet-a"] }
  }
  mock_data "aws_subnet" {
    defaults = { availability_zone = "eu-west-1a", arn = "arn:aws:ec2:eu-west-1:111111111111:subnet/subnet-a" }
  }
  mock_data "aws_security_group" {
    defaults = { arn = "arn:aws:ec2:eu-west-1:111111111111:security-group/sg-staging-web" }
  }
  mock_data "aws_efs_file_system" {
    defaults = { arn = "arn:aws:elasticfilesystem:eu-west-1:111111111111:file-system/fs-staging" }
  }
  mock_data "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::111111111111:role/napkin-staging-admin" }
  }
  mock_resource "aws_rds_cluster" {
    defaults = {
      master_user_secret = [{ secret_arn = "arn:aws:secretsmanager:eu-west-1:111111111111:secret:master", kms_key_id = "k", secret_status = "active" }]
      port               = 5432
      endpoint           = "napkin-production.cluster-x.eu-west-1.rds.amazonaws.com"
    }
  }
}
mock_provider "random" {}

variables {
  github_oidc_provider_arn    = "arn:aws:iam::111111111111:oidc-provider/token.actions.githubusercontent.com"
  production_relay_url        = "https://relay.lambda-url.eu-west-1.on.aws/"
  production_relay_secret_arn = "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-hackathon/TOKEN_SECRET-t"
  production_service_key_arn  = "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-hackathon/SERVICE_KEY-s"
  agencies = {
    sandbox = { slot = 20 }
  }
}

run "plans_production_with_uats_settings" {
  command = plan

  assert {
    condition     = local.name == "napkin-production" && var.vpc_cidr == "10.42.0.0/16"
    error_message = "production is napkin-production on 10.42.0.0/16 (staging 10.40, UAT 10.41)"
  }
  assert {
    condition     = var.deletion_protection
    error_message = "production's Aurora is protected from deletion"
  }
  assert {
    condition     = aws_acm_certificate.studio.domain_name == "studio.napkin.ie" && aws_acm_certificate.studio.validation_method == "DNS"
    error_message = "the certificate is for studio.napkin.ie, validated by the record already at Blacknight"
  }
  assert {
    condition     = module.services.web_environment["NAPKIN_AUTH"] == "cognito" && contains(keys(module.services.web_environment), "NAPKIN_COGNITO_CLIENT_ID")
    error_message = "production signs in with passwords from the user pool (owner, 2026-12-10)"
  }
  assert {
    condition     = module.services.web_environment["NAPKIN_AUTH_ROSTER"] == "/srv/napkin/accounts.tsv"
    error_message = "the People list stays the gate"
  }
  assert {
    condition     = module.identity.temporary_password_validity_days == 90
    error_message = "first sign-in claims stay good for 90 days"
  }
  assert {
    condition     = contains(keys(module.services.web_secrets), "NAPKIN_CLAIM_SECRET")
    error_message = "napkin-web reads the claim secret the identity module makes"
  }
  assert {
    condition     = length(module.services.execution_secret_arns) == length(module.services.web_secrets) + length(module.services.middleware_secret_arns) + length(module.services.deck_secret_arns)
    error_message = "the execution role may read every task secret"
  }
  assert {
    condition     = module.services.web_environment["NAPKIN_PRODUCTION_RELAY_URL"] == "https://relay.lambda-url.eu-west-1.on.aws/"
    error_message = "production serves the Production Tool through the relay"
  }
  assert {
    condition     = module.services.middleware_task.containers == ["middleware", "deck"]
    error_message = "the Deck Maker engine runs beside the middleware"
  }
  assert {
    condition     = one([for e in module.services.deck_container[0].environment : e.value if e.name == "NAPKIN_DECK_IMAGES"]) == "1" && one([for e in module.services.deck_container[0].environment : e.value if e.name == "NAPKIN_DECK_IMAGES_MAX_USD"]) == "2.00"
    error_message = "paid deck pictures are on, capped at 2.00 USD per deck"
  }
  assert {
    condition     = module.services.middleware_environment["NAPKIN_TERRITORY_DATA"] == "/territory"
    error_message = "Ideation's store is on EFS"
  }
  assert {
    condition     = module.services.middleware_environment["NAPKIN_TERRITORY_IMAGES"] == "1" && module.services.middleware_environment["NAPKIN_TERRITORY_IMAGES_MAX_USD"] == "2.00"
    error_message = "Ideation's pictures are on, capped at 2.00 USD per document"
  }
  assert {
    condition     = module.services.middleware_secret_arns["RUNWAYML_API_SECRET"] == data.aws_secretsmanager_secret.runway[0].arn && module.services.deck_secret_arns["RUNWAYML_API_SECRET"] == data.aws_secretsmanager_secret.runway[0].arn
    error_message = "both picture steps read the relay's Runway key"
  }
  assert {
    condition     = module.services.middleware_environment["NAPKIN_TERRITORY_MAX_USD"] == "8.00"
    error_message = "an Ideation document may spend up to 8.00 USD on Claude (owner, 2026-12-10)"
  }
  assert {
    condition     = module.services.middleware_environment["NAPKIN_BRIEF_JUDGE"] == "review"
    error_message = "the brief judge is review (decided 2026-12-04)"
  }
  assert {
    condition     = lookup(module.services.middleware_environment, "NAPKIN_RUNLOG_BODIES", "") == "1" && lookup(module.services.web_environment, "NAPKIN_DOGFOOD", "") == "1"
    error_message = "production keeps staging's dogfood record and run log (the testers move here)"
  }
  assert {
    condition     = keys(module.databases.secret_arns) == ["napkin_agency_sandbox", "napkin_category"]
    error_message = "the category database and the sandbox agency's, as on staging"
  }
  assert {
    condition     = aws_secretsmanager_secret.tavily.name == "napkin-production/research/tavily-api-key" && aws_secretsmanager_secret.jev.name == "napkin-production/research/jev-api-key"
    error_message = "production's own research keys, never staging's"
  }
  assert {
    condition     = length(aws_budgets_budget.monthly) == 0
    error_message = "staging's account-wide budgets already watch this account"
  }
}

run "copies_staging_one_way_until_a_rollback_needs_the_other" {
  command = plan

  assert {
    condition     = aws_datasync_location_efs.staging.subdirectory == "/napkin-web" && aws_datasync_location_efs.production.subdirectory == "/napkin-web"
    error_message = "the copy moves web's workspaces only"
  }
  assert {
    condition     = aws_datasync_task.from_staging.options[0].preserve_deleted_files == "REMOVE" && aws_datasync_task.from_staging.options[0].overwrite_mode == "ALWAYS"
    error_message = "a mirror: production's derived state and slim marker go, so the next start rebuilds and slims once"
  }
  assert {
    condition     = aws_datasync_location_efs.staging.ec2_config[0].security_group_arns == toset(["arn:aws:ec2:eu-west-1:111111111111:security-group/sg-staging-web"])
    error_message = "staging's EFS is read through staging's own web group: nothing in staging changes"
  }
  assert {
    condition     = length(aws_datasync_task.to_staging) == 0
    error_message = "no task can write staging's EFS until a rollback turns rollback_copy on"
  }
  assert {
    condition     = aws_s3_bucket_lifecycle_configuration.migration.rule[0].expiration[0].days == 14
    error_message = "the dumps and snapshots expire"
  }
}

run "the_rollback_copy_is_made_only_when_asked" {
  command = plan

  variables {
    rollback_copy = true
  }

  assert {
    condition     = length(aws_datasync_task.to_staging) == 1
    error_message = "rollback_copy makes the reverse task"
  }
}

run "refuses_half_a_production_relay" {
  command = plan

  variables {
    production_service_key_arn = ""
  }

  expect_failures = [var.production_service_key_arn]
}
