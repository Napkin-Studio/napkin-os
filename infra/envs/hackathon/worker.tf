# The sound worker (features/audio-elevenlabs.clan, production-tool/relay/worker.py): the only function that can read
# ElevenLabs' key and the only one that calls it. The relay starts it asynchronously with one finished request and reads
# the answer from work/<request>/ in the bucket. It has no URL and no other caller.
#
# The key is put by hand, like the relay's (secrets.tf), and is NOT one of the relay's secrets:
#   aws secretsmanager put-secret-value --secret-id napkin-hackathon/ELEVENLABS_API_KEY --secret-string '...'
# With no value, or PLACEHOLDER, sound answers "Sound is not set up yet." The worker reads it at every run, so taking it
# away stops sound at once.

resource "aws_secretsmanager_secret" "worker" {
  name                    = "${local.name}/ELEVENLABS_API_KEY"
  description             = "Production Tool sound worker: ELEVENLABS_API_KEY (value put by hand)"
  recovery_window_in_days = 0
}

resource "aws_iam_role" "worker" {
  name               = "${local.name}-worker"
  assume_role_policy = data.aws_iam_policy_document.lambda_trust.json
}

data "aws_iam_policy_document" "worker" {
  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.worker.arn}:*"]
  }
  statement {
    sid       = "Key"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.worker.arn]
  }
  # Its own claims, cancel notes and results. A recording it sends on is read by its public address, as Runway reads one.
  statement {
    sid       = "Work"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${aws_s3_bucket.site.arn}/work/*"]
  }
  statement {
    sid       = "WriteSounds"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.site.arn}/out/*"]
  }
  # So reading a cancel note that is not there is a 404, not a 403.
  statement {
    sid       = "ListForExists"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.site.arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["work/*"]
    }
  }
}

resource "aws_iam_role_policy" "worker" {
  name   = "worker"
  role   = aws_iam_role.worker.id
  policy = data.aws_iam_policy_document.worker.json
}

# The same package as the relay (the deploy workflow uploads it), another handler.
resource "aws_lambda_function" "worker" {
  function_name    = "${local.name}-worker"
  role             = aws_iam_role.worker.arn
  runtime          = "python3.12"
  architectures    = ["x86_64"]
  handler          = "worker.handler"
  filename         = data.archive_file.placeholder.output_path
  source_code_hash = data.archive_file.placeholder.output_base64sha256
  publish          = true
  memory_size      = 512
  # The worker gives a call 600 s, waits after a busy answer included (worker.py CALL_S), and keeps time to write its
  # result. The relay waits config jobTimeoutS.audio, 960 s by default.
  timeout = 900

  environment {
    variables = {
      BUCKET     = aws_s3_bucket.site.id
      SECRET_ARN = aws_secretsmanager_secret.worker.arn
    }
  }

  lifecycle {
    ignore_changes = [filename, source_code_hash, layers]
  }
  depends_on = [aws_cloudwatch_log_group.worker, aws_iam_role_policy.worker]
}

resource "aws_lambda_alias" "worker_live" {
  name             = "live"
  function_name    = aws_lambda_function.worker.function_name
  function_version = aws_lambda_function.worker.version
  lifecycle {
    ignore_changes = [function_version]
  }
}

# Never run twice (a second run could be paid twice; worker.py also claims each request), and never late: the relay has
# told the person by then (elevenlabs.START_WITHIN_S is the same 300 s).
resource "aws_lambda_function_event_invoke_config" "worker" {
  function_name                = aws_lambda_function.worker.function_name
  qualifier                    = aws_lambda_alias.worker_live.name
  maximum_retry_attempts       = 0
  maximum_event_age_in_seconds = 300
}
