# The Producer's run host (features/producer-run-host.clan): one ECS Fargate task per run. The relay starts a task
# with ecs:RunTask and returns at once; the task loads the run's record from S3 (tenants/<tenant>/runs/<run>/), works
# until the run is done or waits for a person, and ends. Nothing runs, and nothing is paid for, while a person decides.
#
# Its own small VPC: two public subnets, no NAT (the task takes no inbound traffic and talks only to AWS over HTTPS,
# so a public IP behind a security group with no inbound rule is as closed, and the NAT's $35 a month buys nothing);
# an S3 gateway endpoint keeps the record's reads and writes off the internet. 1 vCPU, 2 GB, x86, on demand (not Spot).
#
# Terraform creates the task definition with a placeholder image; the deploy workflow (part `producer`) builds the
# image, pushes it to the repository below and registers a new revision, as staging's deploy does for its services.
# A person applies this: `terraform plan` and `apply` need the owner's AWS login (design.rollout).

locals {
  producer      = "${local.name}-producer"
  producer_cidr = "10.42.0.0/24"
  producer_azs  = ["${var.region}a", "${var.region}b"]
}

# ── network ─────────────────────────────────────────────────────────────────

resource "aws_vpc" "producer" {
  cidr_block           = local.producer_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = local.producer }
}

resource "aws_subnet" "producer_public" {
  count                   = length(local.producer_azs)
  vpc_id                  = aws_vpc.producer.id
  availability_zone       = local.producer_azs[count.index]
  cidr_block              = cidrsubnet(local.producer_cidr, 2, count.index)
  map_public_ip_on_launch = false # the relay asks for a public IP per task (assignPublicIp ENABLED)
  tags                    = { Name = "${local.producer}-public-${count.index}" }
}

resource "aws_internet_gateway" "producer" {
  vpc_id = aws_vpc.producer.id
  tags   = { Name = local.producer }
}

resource "aws_route_table" "producer_public" {
  vpc_id = aws_vpc.producer.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.producer.id
  }
  tags = { Name = "${local.producer}-public" }
}

resource "aws_route_table_association" "producer_public" {
  count          = length(aws_subnet.producer_public)
  subnet_id      = aws_subnet.producer_public[count.index].id
  route_table_id = aws_route_table.producer_public.id
}

resource "aws_vpc_endpoint" "producer_s3" {
  vpc_id            = aws_vpc.producer.id
  service_name      = "com.amazonaws.${var.region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [aws_route_table.producer_public.id]
  tags              = { Name = "${local.producer}-s3" }
}

# Out on HTTPS only (Bedrock, S3, DynamoDB, ECR, CloudWatch Logs); nothing comes in.
resource "aws_security_group" "producer" {
  name        = local.producer
  description = "Producer run tasks: HTTPS out, nothing in"
  vpc_id      = aws_vpc.producer.id
  egress {
    description = "HTTPS to AWS APIs"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

# ── image, cluster, logs ─────────────────────────────────────────────────────

resource "aws_ecr_repository" "producer" {
  name                 = "${local.name}/producer"
  image_tag_mutability = "MUTABLE"
  force_delete         = false
  image_scanning_configuration {
    scan_on_push = true
  }
  encryption_configuration {
    encryption_type = "AES256"
  }
}

resource "aws_ecr_lifecycle_policy" "producer" {
  repository = aws_ecr_repository.producer.name
  policy = jsonencode({ rules = [{
    rulePriority = 1, description = "keep the last 5 images"
    selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 5 }
    action       = { type = "expire" }
  }] })
}

resource "aws_ecs_cluster" "producer" {
  name = local.producer
}

resource "aws_cloudwatch_log_group" "producer" {
  name              = "/napkin/${local.producer}"
  retention_in_days = 14
}

# ── roles ───────────────────────────────────────────────────────────────────

data "aws_iam_policy_document" "producer_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# What ECS itself needs to start the task: pull the image, write the logs.
resource "aws_iam_role" "producer_exec" {
  name               = "${local.producer}-exec"
  assume_role_policy = data.aws_iam_policy_document.producer_trust.json
}

resource "aws_iam_role_policy_attachment" "producer_exec" {
  role       = aws_iam_role.producer_exec.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# What the run itself may do. The tenant is bound in code (producer.sources.Scope); IAM cannot narrow a role to one
# run, so the role may write any tenant's runs/ prefix (open_questions).
resource "aws_iam_role" "producer_task" {
  name               = "${local.producer}-task"
  assume_role_policy = data.aws_iam_policy_document.producer_trust.json
}

data "aws_iam_policy_document" "producer_task" {
  statement {
    sid       = "Runs"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.site.arn}/tenants/*/runs/*", "${aws_s3_bucket.site.arn}/producer-active/*"]
  }
  statement {
    sid       = "ListRuns"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.site.arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["tenants/*/runs/*"]
    }
  }
  # The agency's month and the global spend stop (relay/ledger.py): a run counts against the cap like any job.
  statement {
    sid       = "Ledger"
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"]
    resources = [aws_dynamodb_table.quotas.arn]
  }
  # Claude in the EU only (owner rule 2026-12-25): the eu. inference profiles and the EU regions' models behind them.
  statement {
    sid     = "ClaudeInTheEU"
    actions = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
    resources = [
      "arn:aws:bedrock:${var.region}:${local.account_id}:inference-profile/eu.anthropic.claude-*",
      "arn:aws:bedrock:eu-*::foundation-model/anthropic.claude-*",
    ]
  }
}

resource "aws_iam_role_policy" "producer_task" {
  name   = "producer"
  role   = aws_iam_role.producer_task.id
  policy = data.aws_iam_policy_document.producer_task.json
}

# ── the task ────────────────────────────────────────────────────────────────

resource "aws_ecs_task_definition" "producer" {
  family                   = local.producer
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 1024
  memory                   = 2048
  execution_role_arn       = aws_iam_role.producer_exec.arn
  task_role_arn            = aws_iam_role.producer_task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  container_definitions = jsonencode([{
    name      = "producer"
    image     = "${aws_ecr_repository.producer.repository_url}:bootstrap"
    essential = true
    # The relay names the run: containerOverrides command ["serve", "tenants/<tenant>/runs/<run>"].
    command = ["serve", "--self-test"]
    environment = [
      { name = "BUCKET", value = aws_s3_bucket.site.id },
      { name = "QUOTAS_TABLE", value = aws_dynamodb_table.quotas.name },
      { name = "JOBS_TABLE", value = aws_dynamodb_table.jobs.name },
      { name = "AWS_REGION", value = var.region },
      { name = "NAPKIN_MODEL_API", value = "bedrock" },
    ]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.producer.name
        awslogs-region        = var.region
        awslogs-stream-prefix = "run"
      }
    }
  }])
  # The deploy registers revisions with the real image; Terraform keeps the family's shape.
  lifecycle {
    ignore_changes = [container_definitions]
  }
}
