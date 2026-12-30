# The whole uat stack planned against mocked providers: catches AWS-side
# argument rules (names, descriptions, enums) without an account.
#   cd infra/envs/uat && terraform init -backend=false && terraform test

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
  # staging's layer secrets, found by name (staging-layers.tf)
  mock_data "aws_secretsmanager_secrets" {
    defaults = {
      names = ["napkin-staging/db/napkin_agency_acme", "napkin-staging/db/napkin_category"]
      arns  = ["arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-staging/db/napkin_agency_acme-a", "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-staging/db/napkin_category-c"]
    }
  }
  mock_data "aws_secretsmanager_secret" {
    defaults = { kms_key_id = "arn:aws:kms:eu-west-1:111111111111:key/staging" }
  }
  mock_data "aws_vpc" {
    defaults = { id = "vpc-staging", cidr_block = "10.40.0.0/16" }
  }
  mock_resource "aws_rds_cluster" {
    defaults = {
      master_user_secret = [{ secret_arn = "arn:aws:secretsmanager:eu-west-1:111111111111:secret:master", kms_key_id = "k", secret_status = "active" }]
      port               = 5432
      endpoint           = "napkin-uat.cluster-x.eu-west-1.rds.amazonaws.com"
    }
  }
}
mock_provider "random" {}

variables {
  github_oidc_provider_arn = "arn:aws:iam::111111111111:oidc-provider/token.actions.githubusercontent.com"
  budget_emails            = ["alerts@example.com", "hello@example.com"]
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
    error_message = "uat signs in with a password from the user pool (features/uat-password-sign-in.clan)"
  }
  assert {
    condition     = module.services.web_environment["NAPKIN_AUTH_ROSTER"] == "/srv/napkin/accounts.tsv"
    error_message = "uat keeps the People list as the gate, seeded from the image's roster"
  }
  assert {
    condition     = module.identity.temporary_password_validity_days == 90
    error_message = "uat's temporary passwords (and so the blank-password claims) stay good for 90 days"
  }
  # The claim secret's ARN is known only after apply (a mocked resource), so these
  # read what the plan knows (no override_during: CI runs Terraform 1.10): the
  # secret's name in the task, and that the role may read as many secrets as the
  # tasks name. Its value and grant are pinned with known ARNs in
  # infra/modules/services/tests/people_list.tftest.hcl.
  assert {
    condition     = contains(keys(module.services.web_secrets), "NAPKIN_CLAIM_SECRET")
    error_message = "napkin-web reads the claim secret the identity module makes"
  }
  assert {
    # the spend key is read by both tasks and listed once (the - 1)
    condition     = length(module.services.execution_secret_arns) == length(module.services.web_secrets) + length(module.services.middleware_secret_arns) + length(module.services.deck_secret_arns) - 1
    error_message = "the execution role may read every task secret, the claim secret included"
  }
  assert {
    condition     = lookup(module.services.web_environment, "NAPKIN_DOGFOOD", "") == "1"
    error_message = "uat is the dogfood build (features/dogfood-telemetry.clan)"
  }
  assert {
    condition     = lookup(module.services.middleware_environment, "NAPKIN_RUNLOG_DIR", "") == "/runlog"
    error_message = "uat keeps the middleware's run log (features/dogfood-log-quality.clan)"
  }
  assert {
    condition     = lookup(module.services.middleware_environment, "NAPKIN_RUNLOG_BODIES", "") == "1"
    error_message = "uat's run log holds what the models and searches saw (features/brief-fact-provenance.clan)"
  }
  assert {
    condition     = module.services.middleware_mounts[0].sourceVolume == "runlog" && module.services.middleware_mounts[0].containerPath == "/runlog"
    error_message = "the run log is on EFS, so it outlives a task and napkin-web can read it"
  }
}

# features/deck-cloud.clan: the Deck Maker engine is a second container of the middleware task on UAT.
run "uat_runs_the_deck_engine_beside_the_middleware" {
  command = plan

  assert {
    condition     = module.services.middleware_task.containers == ["middleware", "deck"] && module.services.middleware_task.cpu == 2048 && module.services.middleware_task.memory == 4096
    error_message = "two containers in a 2048 / 4096 task"
  }
  assert {
    condition     = module.services.deck_container[0].essential == false && module.services.deck_container[0].memory == 2048
    error_message = "the deck container is not essential and has its own memory limit, so it cannot take the middleware down"
  }
  assert {
    condition     = module.services.middleware_environment["NAPKIN_DECK_ENGINE_URL"] == "http://127.0.0.1:8793"
    error_message = "the middleware reaches the engine on the task's loopback"
  }
  assert {
    condition = alltrue([for k, v in {
      NAPKIN_DECK_LIVE   = "1", NAPKIN_DECK_MAX_USD = "6.00", NAPKIN_MODEL_API = "bedrock", NAPKIN_MODEL_REGION = "eu-west-1",
      NAPKIN_DECK_RENDER = "auto", NAPKIN_DECK_GUARD = "claude", NAPKIN_DECK_IMAGES = "1", NAPKIN_DECK_IMAGES_MAX_USD = "2.00", NAPKIN_DECK_DATA = "/data", NAPKIN_DECK_PORT = "8793",
    } : one([for e in module.services.deck_container[0].environment : e.value if e.name == k]) == v])
    error_message = "the engine runs live and capped on Bedrock, drawn by the image's LibreOffice (the repair loop runs), its pictures checked by Claude and capped at USD 2.00 per deck"
  }
  assert {
    condition     = one([for s in module.services.deck_container[0].secrets : s.valueFrom if s.name == "RUNWAYML_API_SECRET"]) == data.aws_secretsmanager_secret.runway[0].arn
    error_message = "the UAT deck container reads the relay's existing Runway key as RUNWAYML_API_SECRET"
  }
  assert {
    condition     = contains(module.services.execution_secret_arns, data.aws_secretsmanager_secret.runway[0].arn)
    error_message = "the task execution role may read the Runway key when starting the deck container"
  }
  assert {
    condition     = module.services.deck_container[0].mountPoints[0].sourceVolume == "deck" && module.services.deck_container[0].mountPoints[0].containerPath == "/data"
    error_message = "the run cache is on EFS, so it outlives a task"
  }
  assert {
    condition     = contains(keys(module.services.ecr), "deck")
    error_message = "a repository for the deck image"
  }
}

run "uat_with_the_deck_engine_off_is_as_before" {
  command = plan

  variables {
    deck_enabled = false
  }

  assert {
    condition     = module.services.middleware_task.containers == ["middleware"] && module.services.middleware_task.cpu == 1024 && module.services.middleware_task.memory == 2048
    error_message = "one container, the old size"
  }
  assert {
    condition     = !contains(keys(module.services.middleware_environment), "NAPKIN_DECK_ENGINE_URL") && length(module.services.deck_container) == 0 && !contains(keys(module.services.ecr), "deck")
    error_message = "no engine URL, no container, no repository"
  }
}

# features/territories-cloud.clan (owner, 2026-11-26): the Territories store is on EFS, so a deploy keeps each
# document's ledger, caps, stages and the guard against paying twice for pictures.
run "uat_keeps_the_territories_store_on_efs" {
  command = plan

  assert {
    condition     = [for m in module.services.middleware_mounts : "${m.sourceVolume}:${m.containerPath}"] == ["runlog:/runlog", "territory:/territory"]
    error_message = "the run log and the Territories store, each on its own EFS access point"
  }
  assert {
    condition     = module.services.middleware_environment["NAPKIN_TERRITORY_DATA"] == "/territory"
    error_message = "the engine's store is the mounted folder, not the image's scratch path"
  }
  assert {
    condition     = module.services.middleware_task.containers == ["middleware", "deck"]
    error_message = "the store adds no container"
  }
}

run "uat_ideation_pictures_can_be_turned_off_with_no_middleware_runway_secret" {
  command = plan

  variables {
    territory_images = false
  }

  assert {
    condition     = !contains(keys(module.services.middleware_environment), "NAPKIN_TERRITORY_IMAGES") && !contains(keys(module.services.middleware_secret_arns), "RUNWAYML_API_SECRET")
    error_message = "territory_images=false turns Make pictures off and the Runway key is not added to the middleware"
  }
  assert {
    condition     = length(data.aws_secretsmanager_secret.runway) == 1 && module.services.deck_secret_arns["RUNWAYML_API_SECRET"] == data.aws_secretsmanager_secret.runway[0].arn
    error_message = "the one shared lookup supplies the enabled deck container"
  }
}

run "uat_ideation_pictures_are_on_by_default_and_use_the_relays_runway_key" {
  command = plan

  assert {
    condition     = module.services.middleware_environment["NAPKIN_TERRITORY_IMAGES"] == "1" && module.services.middleware_environment["NAPKIN_TERRITORY_IMAGES_MAX_USD"] == "2.00"
    error_message = "Make pictures on, USD 2.00 per document (owner, 2026-11-26 and 2026-12-06)"
  }
  assert {
    condition     = !contains(keys(module.services.middleware_environment), "VISUALS_CLIENT_TO_RUNWAY")
    error_message = "client material stays refused for Runway"
  }
  assert {
    condition     = module.services.middleware_secret_arns["RUNWAYML_API_SECRET"] == data.aws_secretsmanager_secret.runway[0].arn && data.aws_secretsmanager_secret.runway[0].name == "napkin-hackathon/RUNWAY_API_KEY"
    error_message = "the middleware reads the relay's own Runway secret, found by name"
  }
}

run "uat_can_turn_deck_pictures_off_without_a_deck_runway_secret" {
  command = plan

  variables {
    deck_images = false
  }

  assert {
    condition     = one([for e in module.services.deck_container[0].environment : e.value if e.name == "NAPKIN_DECK_IMAGES"]) == "0"
    error_message = "deck_images=false disables UAT deck picture generation"
  }
  assert {
    condition     = !contains([for s in module.services.deck_container[0].secrets : s.name], "RUNWAYML_API_SECRET")
    error_message = "the deck container has no Runway secret while deck pictures are off"
  }
}

run "uat_can_roll_the_deck_back_to_the_web_render" {
  command = plan

  variables {
    deck_render = "web"
  }

  assert {
    condition     = one([for e in module.services.deck_container[0].environment : e.value if e.name == "NAPKIN_DECK_RENDER"]) == "web"
    error_message = "deck_render=web draws the deck without LibreOffice again (no repair loop), as before the design layer"
  }
}

run "uat_with_the_territories_store_off_is_as_before" {
  command = plan

  variables {
    territory_enabled = false
  }

  assert {
    condition     = [for m in module.services.middleware_mounts : "${m.sourceVolume}:${m.containerPath}"] == ["runlog:/runlog"] && !contains(keys(module.services.middleware_environment), "NAPKIN_TERRITORY_DATA")
    error_message = "only the run log mount, and the image's own store path"
  }
}

run "uat_is_its_own_stack_and_takes_any_branch" {
  command = plan

  assert {
    condition     = local.name == "napkin-uat"
    error_message = "UAT's resources are all named napkin-uat-*, never staging's"
  }
  assert {
    condition     = var.vpc_cidr == "10.41.0.0/16"
    error_message = "UAT's network does not overlap staging's 10.40.0.0/16"
  }
}

# Owner, 2026-11-11: "allow it to hit the same thing as staging". UAT's middleware uses staging's layer
# databases where staging has them, over a peering, and keeps its own for the rest.
run "uat_uses_staging_layers" {
  command = plan

  assert {
    condition     = module.services.middleware_secret_arns["NAPKIN_LAYERS_DSN"] == "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-staging/db/napkin_category-c"
    error_message = "the category layer is staging's"
  }
  assert {
    condition     = module.services.middleware_secret_arns["NAPKIN_LAYERS_AGENCY_DSN_ACME"] == "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-staging/db/napkin_agency_acme-a"
    error_message = "an agency staging has is staging's"
  }
  assert {
    condition     = !contains(keys(local.staging_db_arns), "napkin_agency_globex") && contains(keys(module.services.middleware_secret_arns), "NAPKIN_LAYERS_AGENCY_DSN_GLOBEX")
    error_message = "an agency staging lacks keeps UAT's own database"
  }
  assert {
    condition     = length(aws_vpc_peering_connection.staging) == 1 && aws_route.staging_to_uat[0].destination_cidr_block == "10.41.0.0/16" && aws_vpc_security_group_ingress_rule.staging_db_from_uat[0].from_port == 5432
    error_message = "peered, routed both ways, and staging's Aurora takes Postgres from UAT"
  }
  assert {
    condition     = can(regex("^[a-zA-Z0-9. _:/()#,@+=&;{}!$*\\[\\]-]{0,255}$", aws_vpc_security_group_ingress_rule.staging_db_from_uat[0].description))
    error_message = "a security group rule's description takes only the characters EC2 allows (no apostrophe)"
  }
}

run "uat_can_go_back_to_its_own_layers" {
  command = plan
  variables {
    layers_from_staging = false
  }

  assert {
    condition     = length(local.staging_db_arns) == 0 && length(aws_vpc_peering_connection.staging) == 0 && length(aws_vpc_security_group_ingress_rule.staging_db_from_uat) == 0
    error_message = "off: UAT's own databases, no peering"
  }
}

# features/welcome-invites.clan: napkin-web makes accounts in the pool and sends
# the welcome through SES as sai@napkin.ie, with only those permissions.
run "uat_sends_welcome_emails_from_sai" {
  command = plan
  assert {
    condition     = contains(keys(module.services.web_environment), "NAPKIN_COGNITO_POOL_ID") && contains(keys(module.services.web_environment), "NAPKIN_STUDIO_URL")
    error_message = "napkin-web is told the pool"
  }
  assert {
    condition     = module.services.web_environment["NAPKIN_MAIL_FROM"] == "sai@napkin.ie"
    error_message = "the emails come from sai@napkin.ie"
  }
  assert {
    condition     = aws_sesv2_email_identity.napkin_ie.email_identity == "napkin.ie"
    error_message = "napkin.ie is the SES identity"
  }
}

run "uat_keeps_spend_and_caps" {
  command = plan
  assert {
    condition     = contains(keys(module.services.middleware_secret_arns), "NAPKIN_USAGE_KEY")
    error_message = "the middleware reads the spend key"
  }
  assert {
    condition     = contains(keys(module.services.middleware_environment), "NAPKIN_USAGE_URL")
    error_message = "the middleware is told where to report spend"
  }
  assert {
    condition     = contains(keys(module.services.web_secrets), "NAPKIN_USAGE_KEY")
    error_message = "napkin-web reads the same spend key"
  }
}

# features/uat-address.clan: with a certificate UAT answers at its own name over
# https, and everything that is told the studio's address is told that name.
run "uat_answers_at_its_own_name" {
  command = plan
  variables {
    certificate_arn = "arn:aws:acm:eu-west-1:111111111111:certificate/uat"
    studio_url      = "https://uat.napkin.ie"
  }
  assert {
    condition     = module.services.web_environment["NAPKIN_STUDIO_URL"] == "https://uat.napkin.ie"
    error_message = "emails link to UAT's own name"
  }
  assert {
    condition     = module.services.middleware_environment["NAPKIN_USAGE_URL"] == "https://uat.napkin.ie"
    error_message = "the middleware reports spend to UAT's own name"
  }
  assert {
    condition     = output.studio_url == "https://uat.napkin.ie"
    error_message = "the address output is UAT's own name"
  }
  assert {
    condition     = one(module.services.http_redirect_host) == "uat.napkin.ie"
    error_message = "the old HTTP link redirects to https://uat.napkin.ie, not to the load balancer's own name"
  }
}

run "a_certificate_without_its_name_is_refused" {
  command = plan
  variables {
    certificate_arn = "arn:aws:acm:eu-west-1:111111111111:certificate/uat"
  }
  expect_failures = [output.studio_url]
}

run "uat_without_its_name_keeps_plain_http" {
  command = plan
  assert {
    condition     = length(module.services.http_redirect_host) == 0
    error_message = "with no certificate, port 80 forwards as before"
  }
}
