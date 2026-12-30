output "url" {
  description = "The Production Tool"
  value       = aws_ssm_parameter.public_base_url.insecure_value
}

output "relay_function_url" {
  description = "The relay's own URL (CloudFront /api/* is the way in)"
  value       = aws_lambda_function_url.relay.function_url
}

output "bucket" {
  value = aws_s3_bucket.site.id
}

output "distribution_id" {
  value = aws_cloudfront_distribution.site.id
}

output "jobs_table" {
  value = aws_dynamodb_table.jobs.name
}

output "quotas_table" {
  value = aws_dynamodb_table.quotas.name
}

output "tenants_table" {
  description = "Which agencies may use the tool (production-tool/relay/scripts/tenants.py writes it)"
  value       = aws_dynamodb_table.tenants.name
}

output "blocked_table" {
  value = aws_dynamodb_table.blocked.name
}

output "relay_function" {
  value = aws_lambda_function.relay.function_name
}

output "stitch_function" {
  value = aws_lambda_function.stitch.function_name
}

output "deploy_role_arn" {
  description = "Repository variable AWS_DEPLOY_ROLE_ARN_HACKATHON"
  value       = aws_iam_role.deploy.arn
}

output "secret_ids" {
  description = "Put each value by hand (secrets.tf)"
  value       = { for k, s in aws_secretsmanager_secret.relay : k => s.name }
}

# ── the Producer's run host (producer.tf) ──

output "producer_cluster" {
  value = aws_ecs_cluster.producer.name
}

output "producer_task_family" {
  value = aws_ecs_task_definition.producer.family
}

output "producer_repository_url" {
  description = "Repository variable PRODUCER_ECR_REPO (deploy-production-tool.yml, part producer)"
  value       = aws_ecr_repository.producer.repository_url
}

output "producer_subnet_ids" {
  value = aws_subnet.producer_public[*].id
}

output "producer_security_group" {
  value = aws_security_group.producer.id
}
