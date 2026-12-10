output "instance_id" {
  value = aws_instance.admin.id
}

output "role_arn" {
  description = "The admin host's role: the production cutover's copy grants it the migration bucket"
  value       = aws_iam_role.admin.arn
}
