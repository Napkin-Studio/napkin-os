# terraform test, against mocked providers: no AWS account, no cost.
#   cd infra/modules/services && terraform init -backend=false && terraform test
# Password sign-in with the People list kept as the gate (features/uat-password-sign-in.clan):
# web_people_list and claim_secret_arn add to napkin-web's task only when asked for,
# so a stack that sets neither (staging) plans exactly as before.

mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["eu-west-1a", "eu-west-1b", "eu-west-1c"] }
  }
  mock_data "aws_subnet" {
    defaults = { availability_zone = "eu-west-1a" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "111111111111" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
}

variables {
  name                           = "napkin-test"
  region                         = "eu-west-1"
  vpc_id                         = "vpc-1"
  public_subnet_ids              = ["subnet-a", "subnet-b"]
  private_subnet_ids             = ["subnet-c", "subnet-d"]
  data_clients_security_group_id = "sg-1"
  kms_key_arn                    = "arn:aws:kms:eu-west-1:111111111111:key/data"
  session_secret_arn             = "arn:aws:secretsmanager:eu-west-1:111111111111:secret:session"
  cognito_client_id              = "client"
  github_repository              = "Napkin-Studio/napkin-os"
  github_repository_ids          = "1234"
  github_oidc_provider_arn       = "arn:aws:iam::111111111111:oidc-provider/token.actions.githubusercontent.com"
}

run "cognito_alone_keeps_no_list_and_no_claim_secret" {
  command = plan
  variables {
    web_auth = "cognito"
  }

  assert {
    condition     = output.web_environment["NAPKIN_AUTH"] == "cognito" && output.web_environment["NAPKIN_COGNITO_CLIENT_ID"] == "client"
    error_message = "cognito signs in against the pool"
  }
  assert {
    condition     = !contains(keys(output.web_environment), "NAPKIN_AUTH_ROSTER")
    error_message = "cognito alone has no People list (no NAPKIN_AUTH_ROSTER)"
  }
  assert {
    condition     = keys(output.web_secrets) == ["NAPKIN_SESSION_SECRET"]
    error_message = "cognito alone reads only the session secret (no NAPKIN_CLAIM_SECRET)"
  }
  assert {
    condition     = output.execution_secret_arns == ["arn:aws:secretsmanager:eu-west-1:111111111111:secret:session"]
    error_message = "the execution role reads only the session secret"
  }
}

run "cognito_with_the_list_and_the_claim_secret" {
  command = plan
  variables {
    web_auth         = "cognito"
    web_people_list  = true
    claim_secret_arn = "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-test/web/claim-secret-abc123"
  }

  assert {
    condition     = output.web_environment["NAPKIN_AUTH"] == "cognito" && output.web_environment["NAPKIN_COGNITO_CLIENT_ID"] == "client"
    error_message = "still cognito: passwords from the pool"
  }
  assert {
    condition     = output.web_environment["NAPKIN_AUTH_ROSTER"] == "/srv/napkin/accounts.tsv"
    error_message = "the People list is seeded from the image's roster file"
  }
  assert {
    condition     = output.web_secrets["NAPKIN_CLAIM_SECRET"] == "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-test/web/claim-secret-abc123"
    error_message = "napkin-web reads the claim secret as a task secret"
  }
  assert {
    condition     = contains(output.execution_secret_arns, "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-test/web/claim-secret-abc123")
    error_message = "the execution role may read the claim secret to start the web task"
  }
}

# The secret entry follows the known pair (cognito, web_people_list), so the
# list needs the claim secret's ARN: refused without it.
run "refuses_the_list_without_a_claim_secret" {
  command = plan
  variables {
    web_auth        = "cognito"
    web_people_list = true
  }
  expect_failures = [var.claim_secret_arn]
}

run "roster_is_unchanged" {
  command = plan
  variables {
    web_auth = "roster"
  }

  assert {
    condition     = [for e in local.web_environment : e.name if startswith(e.name, "NAPKIN_AUTH")] == ["NAPKIN_AUTH", "NAPKIN_AUTH_ROSTER"]
    error_message = "roster sets NAPKIN_AUTH_ROSTER once, as before"
  }
  assert {
    condition     = keys(output.web_secrets) == ["NAPKIN_SESSION_SECRET"]
    error_message = "roster reads only the session secret"
  }
}

run "refuses_the_list_without_cognito" {
  command = plan
  variables {
    web_auth        = "roster"
    web_people_list = true
  }
  expect_failures = [var.web_people_list]
}

run "refuses_a_claim_secret_without_the_list" {
  command = plan
  variables {
    web_auth         = "cognito"
    claim_secret_arn = "arn:aws:secretsmanager:eu-west-1:111111111111:secret:napkin-test/web/claim-secret-abc123"
  }
  expect_failures = [var.claim_secret_arn]
}
