output "url" {
  description = "The studio"
  value       = "${var.certificate_arn != "" ? "https" : "http"}://${aws_lb.web.dns_name}"
}

output "deploy_role_arn" {
  description = "GitHub variable AWS_DEPLOY_ROLE_ARN"
  value       = aws_iam_role.deploy.arn
}

output "cluster" {
  value = aws_ecs_cluster.this.name
}

output "ecr" {
  value = { for k, r in aws_ecr_repository.app : k => r.repository_url }
}

output "web_environment" {
  description = "napkin-web's task environment, by name (no secrets)"
  value       = { for e in local.web_environment : e.name => e.value }
}

output "middleware_environment" {
  description = "The middleware's task environment, by name (no secrets)"
  value       = local.middleware_environment
}

output "middleware_mounts" {
  description = "The middleware container's mount points"
  value       = local.middleware_mounts
}

# Which secret each middleware variable reads, by name (the tests read it).
output "middleware_secret_arns" {
  value = var.middleware_secrets
}

output "web_secrets" {
  description = "napkin-web's task secrets: name to the Secrets Manager ARN it is read from (never a value)"
  value       = { for s in local.web_secrets : s.name => s.valueFrom }
}

output "execution_secret_arns" {
  description = "The secrets the execution role may read (GetSecretValue) to start the tasks"
  value       = concat([var.session_secret_arn], values(var.middleware_secrets), values(local.deck_secret_arns), local.production_secret_arns, local.claim_secret_arns)
}

output "deck_container" {
  description = "The deck engine container of the middleware task, as registered (empty when deck_enabled is off)"
  value       = local.deck_container
}

output "deck_environment" {
  description = "The deck engine's environment, even when the sidecar is disabled (tests read shared-module defaults)"
  value       = local.deck_environment
}

output "deck_secret_arns" {
  description = "The deck container secrets actually enabled by deck_images"
  value       = local.deck_secret_arns
}

output "middleware_task" {
  description = "The middleware task's size and container names (the tests read it)"
  value = {
    cpu        = local.middleware_cpu
    memory     = local.middleware_memory
    containers = concat(["middleware"], [for c in local.deck_container : c.name])
  }
}

output "backup_plan_id" {
  description = "The AWS Backup plan for web's EFS, or null when backup_enabled is false"
  value       = one(aws_backup_plan.web[*].id)
}

output "web_file_system_arn" {
  description = "web's EFS (every workspace): the production cutover's copy writes here (features/production-environment)"
  value       = aws_efs_file_system.web.arn
}

output "web_security_group_arn" {
  description = "The group web's tasks run in; the EFS mount targets take NFS from it"
  value       = aws_security_group.web.arn
}
