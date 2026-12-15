# The whole staging stack planned against mocked providers: catches AWS-side
# argument rules (names, descriptions, enums) without an account.
#   cd infra/envs/staging && terraform init -backend=false && terraform test

mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["eu-west-1a", "eu-west-1b", "eu-west-1c"] }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "111111111111" }
  }
  mock_data "aws_subnet" {
    defaults = { availability_zone = "eu-west-1a" }
  }
  # a policy document plans as a JSON policy, as the real one renders
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_resource "aws_rds_cluster" {
    defaults = {
      master_user_secret = [{ secret_arn = "arn:aws:secretsmanager:eu-west-1:111111111111:secret:master", kms_key_id = "k", secret_status = "active" }]
      port               = 5432
      endpoint           = "napkin-staging.cluster-x.eu-west-1.rds.amazonaws.com"
    }
  }
}
mock_provider "random" {}

variables {
  budget_emails = ["alerts@example.com", "hello@example.com"]
  agencies = {
    acme   = { slot = 1 }
    globex = { slot = 2 }
  }
}

run "plans_with_two_agencies" {
  command = plan

  assert {
    condition     = keys(module.databases.secret_arns) == ["napkin_agency_acme", "napkin_agency_globex", "napkin_category"]
    error_message = "S3: one category database plus one per agency"
  }
  assert {
    condition     = length(module.rag.store_secret_arns) == 4
    error_message = "house read-write + house read-only + one key per agency"
  }
  assert {
    condition     = contains(jsondecode(aws_iam_policy.model_invoke.policy).Statement[0].Action, "bedrock:InvokeModel")
    error_message = "the admin host (seeding) may call Claude on Bedrock"
  }
  assert {
    condition     = aws_budgets_budget.monthly["card"].cost_types[0].include_credit && !aws_budgets_budget.monthly["burn"].cost_types[0].include_credit
    error_message = "card = after credits, burn = before credits"
  }
  assert {
    condition     = module.services.web_environment["NAPKIN_AUTH"] == "cognito" && contains(keys(module.services.web_environment), "NAPKIN_COGNITO_CLIENT_ID")
    error_message = "staging signs in with a password from the user pool, as UAT (features/uat-password-sign-in.clan)"
  }
  assert {
    condition     = module.services.web_environment["NAPKIN_AUTH_ROSTER"] == "/srv/napkin/accounts.tsv"
    error_message = "staging keeps the People list as the gate, seeded from the image's roster"
  }
  assert {
    condition     = module.identity.temporary_password_validity_days == 90
    error_message = "staging's temporary passwords (and so the blank-password claims) stay good for 90 days"
  }
  # The claim secret's ARN is known only after apply (a mocked resource), as in UAT's test.
  assert {
    condition     = contains(keys(module.services.web_secrets), "NAPKIN_CLAIM_SECRET")
    error_message = "napkin-web reads the claim secret the identity module makes"
  }
  assert {
    condition     = lookup(module.services.web_environment, "NAPKIN_DOGFOOD", "") == "1"
    error_message = "staging is the dogfood build (features/dogfood-telemetry.clan)"
  }
  assert {
    condition     = lookup(module.services.middleware_environment, "NAPKIN_RUNLOG_DIR", "") == "/runlog"
    error_message = "staging keeps the middleware's run log (features/dogfood-log-quality.clan)"
  }
  assert {
    condition     = lookup(module.services.middleware_environment, "NAPKIN_RUNLOG_BODIES", "") == "1"
    error_message = "staging's run log holds what the models and searches saw (features/brief-fact-provenance.clan)"
  }
  assert {
    condition     = length(module.services.middleware_mounts) == 1 && module.services.middleware_mounts[0].sourceVolume == "runlog" && module.services.middleware_mounts[0].containerPath == "/runlog"
    error_message = "the run log is on EFS, so it outlives a task and napkin-web can read it"
  }
  assert {
    condition     = !contains(keys(module.services.web_environment), "NAPKIN_PRODUCTION_RELAY_URL") && !contains(keys(module.services.web_secrets), "NAPKIN_PRODUCTION_RELAY_SECRET") && !contains(keys(module.services.web_secrets), "NAPKIN_PRODUCTION_SERVICE_KEY")
    error_message = "no Production Tool until a person sets the relay (features/os-sign-in.clan, rollout step 4)"
  }
}

# The Production Tool at /production, once the relay is set (features/os-sign-in.clan).
run "serves_the_production_tool_when_set" {
  command = plan

  variables {
    production_relay_url        = "https://relay.lambda-url.eu-west-1.on.aws"
    production_relay_secret_arn = "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-hackathon/TOKEN_SECRET-abc123"
    production_service_key_arn  = "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-hackathon/SERVICE_KEY-def456"
  }

  assert {
    condition     = module.services.web_environment["NAPKIN_PRODUCTION_RELAY_URL"] == "https://relay.lambda-url.eu-west-1.on.aws"
    error_message = "napkin-web calls the relay at this address"
  }
  assert {
    condition     = module.services.web_secrets["NAPKIN_PRODUCTION_RELAY_SECRET"] == "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-hackathon/TOKEN_SECRET-abc123"
    error_message = "napkin-web signs the Deck's picture pass with the relay's TOKEN_SECRET, read as a task secret"
  }
  assert {
    condition     = module.services.web_secrets["NAPKIN_PRODUCTION_SERVICE_KEY"] == "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-hackathon/SERVICE_KEY-def456"
    error_message = "napkin-web calls the relay with SERVICE_KEY, read as a task secret"
  }
  assert {
    condition     = contains(module.services.execution_secret_arns, "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-hackathon/SERVICE_KEY-def456")
    error_message = "the execution role may read the service key to start the web task"
  }
  assert {
    condition     = contains(module.services.execution_secret_arns, "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-hackathon/TOKEN_SECRET-abc123")
    error_message = "the execution role may read the relay key to start the web task"
  }
}

run "refuses_a_production_relay_without_its_service_key" {
  command = plan

  variables {
    production_relay_url        = "https://relay.lambda-url.eu-west-1.on.aws"
    production_relay_secret_arn = "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-hackathon/TOKEN_SECRET-abc123"
  }

  expect_failures = [var.production_service_key_arn]
}

run "refuses_half_a_production_relay" {
  command = plan

  variables {
    production_relay_url = "https://relay.lambda-url.eu-west-1.on.aws"
  }

  expect_failures = [var.production_relay_secret_arn, var.production_service_key_arn]
}

# features/deck-cloud.clan: staging stays as it was until the owner switches the deck engine on.
run "staging_has_no_deck_engine_yet" {
  command = plan

  assert {
    condition     = module.services.middleware_task.containers == ["middleware"] && !contains(keys(module.services.middleware_environment), "NAPKIN_DECK_ENGINE_URL") && !contains(keys(module.services.ecr), "deck")
    error_message = "one container, no engine URL, no deck repository"
  }
}

run "staging_deck_images_default_off_and_no_runway_secret" {
  command = plan

  assert {
    condition     = module.services.deck_environment["NAPKIN_DECK_IMAGES"] == "0"
    error_message = "the shared module defaults deck pictures off for staging"
  }
  assert {
    condition     = !contains(keys(module.services.deck_secret_arns), "RUNWAYML_API_SECRET")
    error_message = "staging's deck receives no Runway secret"
  }
}

# Ideation's Fable calls name a Bedrock project only once a person has made it (features/ideation-fable-consent.clan).
run "ideation_fable_project_is_off_until_set" {
  command = plan
  variables {
    ideation_fable_project = ""
  }
  assert {
    condition     = !contains(keys(module.services.middleware_environment), "NAPKIN_IDEATION_FABLE_PROJECT")
    error_message = "no project named until a person makes it: those calls fall back to Opus"
  }
}

run "ideation_fable_project_reaches_the_middleware" {
  command = plan
  assert {
    condition     = module.services.middleware_environment["NAPKIN_IDEATION_FABLE_PROJECT"] == "proj_eu6ovs7konpcx6hbbxir"
    error_message = "the middleware names the project for Fable's calls"
  }
}
