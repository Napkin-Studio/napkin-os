# The copy from staging (features/production-environment): the rehearsals and the
# cutover, run by infra/scripts/copy-staging-to-production.sh. Nothing here
# touches staging's stack: staging's EFS is read through staging's own web
# security group (its mount targets already take NFS from it), and staging's
# admin host writes its dumps into a bucket this file owns.
#
# Delete this file, and apply, after the rollback week.

variable "staging_name" {
  description = "Staging's resource prefix: its VPC, EFS, web security group and admin role are found by it"
  type        = string
  default     = "napkin-staging"
}

variable "rollback_copy" {
  description = "Make the reverse DataSync task (production's workspaces back onto staging's EFS, replacing what is there). Off until a rollback after the cutover needs it."
  type        = bool
  default     = false
}

data "aws_vpc" "staging" {
  tags = { Name = var.staging_name }
}

data "aws_subnets" "staging_private" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.staging.id]
  }
  tags = { Tier = "private" }
}

data "aws_subnet" "staging_private" {
  id = sort(data.aws_subnets.staging_private.ids)[0]
}

data "aws_security_group" "staging_web" {
  name   = "${var.staging_name}-web"
  vpc_id = data.aws_vpc.staging.id
}

data "aws_efs_file_system" "staging_web" {
  creation_token = "${var.staging_name}-web"
}

data "aws_iam_role" "staging_admin" {
  name = "${var.staging_name}-admin"
}

data "aws_subnet" "production_private" {
  id = module.network.private_subnet_ids[0]
}

# ── Workspaces: EFS to EFS with DataSync ─────────────────────────────────────
# Only web's /napkin-web (every workspace, the People list, the dogfood record
# and run log). A mirror: what staging lacks is removed here, so production's
# derived state (.napkin/: catalog, desk, frame caches) and its slim marker go,
# and the next start rebuilds the catalog and slims once.

resource "aws_datasync_location_efs" "staging" {
  efs_file_system_arn = data.aws_efs_file_system.staging_web.arn
  subdirectory        = "/napkin-web"
  ec2_config {
    subnet_arn          = data.aws_subnet.staging_private.arn
    security_group_arns = [data.aws_security_group.staging_web.arn]
  }
}

resource "aws_datasync_location_efs" "production" {
  efs_file_system_arn = module.services.web_file_system_arn
  subdirectory        = "/napkin-web"
  ec2_config {
    subnet_arn          = data.aws_subnet.production_private.arn
    security_group_arns = [module.services.web_security_group_arn]
  }
}

resource "aws_cloudwatch_log_group" "datasync" {
  name              = "/napkin/${local.name}/datasync"
  retention_in_days = 30
  kms_key_id        = aws_kms_key.data.arn
}

data "aws_iam_policy_document" "datasync_logs" {
  statement {
    actions   = ["logs:PutLogEvents", "logs:CreateLogStream"]
    resources = ["${aws_cloudwatch_log_group.datasync.arn}:*"]
    principals {
      type        = "Service"
      identifiers = ["datasync.amazonaws.com"]
    }
  }
}

resource "aws_cloudwatch_log_resource_policy" "datasync" {
  policy_name     = "${local.name}-datasync"
  policy_document = data.aws_iam_policy_document.datasync_logs.json
}

locals {
  mirror_options = {
    overwrite_mode         = "ALWAYS"
    preserve_deleted_files = "REMOVE"
    transfer_mode          = "ALL"
    verify_mode            = "ONLY_FILES_TRANSFERRED"
    posix_permissions      = "PRESERVE"
    uid                    = "BOTH"
    gid                    = "BOTH"
    log_level              = "BASIC"
  }
}

resource "aws_datasync_task" "from_staging" {
  name                     = "${local.name}-from-staging"
  source_location_arn      = aws_datasync_location_efs.staging.arn
  destination_location_arn = aws_datasync_location_efs.production.arn
  cloudwatch_log_group_arn = aws_cloudwatch_log_group.datasync.arn
  options {
    overwrite_mode         = local.mirror_options.overwrite_mode
    preserve_deleted_files = local.mirror_options.preserve_deleted_files
    transfer_mode          = local.mirror_options.transfer_mode
    verify_mode            = local.mirror_options.verify_mode
    posix_permissions      = local.mirror_options.posix_permissions
    uid                    = local.mirror_options.uid
    gid                    = local.mirror_options.gid
    log_level              = local.mirror_options.log_level
  }
}

# The rollback after the cutover only: production's workspaces back onto
# staging's, replacing them. Made only when rollback_copy is on; the script
# runs `napkin-web re-embed --apply` on production first.
resource "aws_datasync_task" "to_staging" {
  count                    = var.rollback_copy ? 1 : 0
  name                     = "${local.name}-to-staging"
  source_location_arn      = aws_datasync_location_efs.production.arn
  destination_location_arn = aws_datasync_location_efs.staging.arn
  cloudwatch_log_group_arn = aws_cloudwatch_log_group.datasync.arn
  options {
    overwrite_mode         = local.mirror_options.overwrite_mode
    preserve_deleted_files = local.mirror_options.preserve_deleted_files
    transfer_mode          = local.mirror_options.transfer_mode
    verify_mode            = local.mirror_options.verify_mode
    posix_permissions      = local.mirror_options.posix_permissions
    uid                    = local.mirror_options.uid
    gid                    = local.mirror_options.gid
    log_level              = local.mirror_options.log_level
  }
}

# ── Knowledge layers and Qdrant: through a bucket ────────────────────────────
# Staging's admin host writes pg_dump files and Qdrant snapshots here;
# production's admin host and RAG host read them. No network link between the
# two stacks. Objects expire after 14 days.

resource "aws_s3_bucket" "migration" {
  bucket        = "${local.name}-migration-${data.aws_caller_identity.me.account_id}"
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "migration" {
  bucket                  = aws_s3_bucket.migration.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "migration" {
  bucket = aws_s3_bucket.migration.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "migration" {
  bucket = aws_s3_bucket.migration.id
  rule {
    id     = "expire"
    status = "Enabled"
    filter {}
    expiration {
      days = 14
    }
  }
}

data "aws_iam_policy_document" "migration_bucket" {
  statement {
    sid       = "StagingAdminWrites"
    actions   = ["s3:PutObject", "s3:AbortMultipartUpload", "s3:GetObject", "s3:ListBucket"]
    resources = [aws_s3_bucket.migration.arn, "${aws_s3_bucket.migration.arn}/*"]
    principals {
      type        = "AWS"
      identifiers = [data.aws_iam_role.staging_admin.arn]
    }
  }
  statement {
    sid       = "ProductionAdminReads"
    actions   = ["s3:GetObject", "s3:ListBucket", "s3:PutObject"]
    resources = [aws_s3_bucket.migration.arn, "${aws_s3_bucket.migration.arn}/*"]
    principals {
      type        = "AWS"
      identifiers = [module.admin.role_arn]
    }
  }
  statement {
    sid       = "TlsOnly"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.migration.arn, "${aws_s3_bucket.migration.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "migration" {
  bucket     = aws_s3_bucket.migration.id
  policy     = data.aws_iam_policy_document.migration_bucket.json
  depends_on = [aws_s3_bucket_public_access_block.migration]
}

output "migration" {
  description = "What copy-staging-to-production.sh reads"
  value = {
    bucket              = aws_s3_bucket.migration.bucket
    from_staging_task   = aws_datasync_task.from_staging.arn
    to_staging_task     = one(aws_datasync_task.to_staging[*].arn)
    production_admin_id = module.admin.instance_id
    production_rag_ip   = module.rag.private_ip
  }
}
