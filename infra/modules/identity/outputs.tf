output "user_pool_id" {
  description = "For scripts/create-users.sh"
  value       = aws_cognito_user_pool.studio.id
}

output "client_id" {
  description = "NAPKIN_COGNITO_CLIENT_ID for napkin-web"
  value       = aws_cognito_user_pool_client.web.id
}

output "session_secret_arn" {
  description = "NAPKIN_SESSION_SECRET for napkin-web, from Secrets Manager"
  value       = aws_secretsmanager_secret.session.arn
}

output "claim_secret_arn" {
  description = "NAPKIN_CLAIM_SECRET for napkin-web, from Secrets Manager; empty unless claim_secret is on"
  value       = var.claim_secret ? aws_secretsmanager_secret.claim[0].arn : ""
}

output "temporary_password_validity_days" {
  description = "How long an admin-made temporary password stays good, as the pool is planned (the tests read it)"
  value       = one(aws_cognito_user_pool.studio.password_policy[*].temporary_password_validity_days)
}

output "user_pool_arn" {
  description = "The pool napkin-web's welcome emails make accounts in (features/welcome-invites.clan)"
  value       = aws_cognito_user_pool.studio.arn
}
