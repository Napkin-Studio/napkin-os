variable "env" {
  type    = string
  default = "uat"
}

# Ireland: close to the team, EU data for EU agencies. No residency constraint
# is known yet; changing region later means recreating the stack.
variable "region" {
  type    = string
  default = "eu-west-1"
}

variable "vpc_cidr" {
  type    = string
  default = "10.41.0.0/16"
}

variable "aurora_engine_version" {
  type    = string
  default = "16.15"
}

variable "aurora_min_acu" {
  type    = number
  default = 0
}

variable "aurora_max_acu" {
  type    = number
  default = 4
}

variable "aurora_seconds_until_auto_pause" {
  type    = number
  default = 1800
}

variable "deletion_protection" {
  type    = bool
  default = true
}

variable "rag_instance_type" {
  type    = string
  default = "t4g.medium"
}

variable "house_volume_gb" {
  type    = number
  default = 20
}

# The agencies this stack serves, keyed by org slug. Each gets a RAG learnings
# store (its own Qdrant, disk, key and port) and napkin_agency_<slug>.
# See modules/rag-host/variables.tf for the fields and the offboarding order.
variable "agencies" {
  type = map(object({
    slot        = number
    volume_gb   = optional(number, 5)
    memory_mb   = optional(number, 512)
    own_kms_key = optional(bool, true)
    state       = optional(string, "active")
  }))
  default = {}
}

variable "qdrant_version" {
  type    = string
  default = "v1.19.1"
}

variable "budget_emails" {
  description = "Where budget alerts go; empty = no budgets."
  type        = list(string)
  default     = []
}

# Two budgets, because promotional credits pay most of the bill:
#   burn  everything the stack uses, credits or not: are we spending the credit
#         faster than planned?
#   card  only what the credits do not cover: is real money leaving the card?
variable "monthly_budget_usd" {
  description = "The burn budget: gross monthly cost, credits ignored."
  type        = number
  default     = 150
}

variable "monthly_card_budget_usd" {
  description = "The card budget: monthly cost after credits."
  type        = number
  default     = 5
}

variable "github_repository" {
  description = "owner/repo whose main branch deploys"
  type        = string
  default     = "Napkin-Studio/napkin-os"
}

variable "github_repository_ids" {
  description = "That repository in GitHub's immutable OIDC subject, owner@id/repo@id"
  type        = string
  default     = "Napkin-Studio@333384631/napkin-os@1404617212"
}

variable "certificate_arn" {
  description = "ACM certificate for the studio's HTTPS; empty serves HTTP on the load balancer's own name"
  type        = string
  default     = ""
}

variable "studio_url" {
  description = "UAT's own address, such as https://uat.napkin.ie (features/uat-address.clan): what emails link to and where the middleware reports spend. Set it with certificate_arn; the DNS record for the name lives at the DNS host and points at the load balancer. Empty: the load balancer's own name."
  type        = string
  default     = ""
  validation {
    condition     = var.studio_url == "" || can(regex("^https://[a-z0-9.-]+$", var.studio_url))
    error_message = "studio_url is https://<name> with no path or trailing slash, such as https://uat.napkin.ie."
  }
}

variable "middleware_count" {
  description = "Middleware tasks (the knowledge layers run in it, on Aurora: server/napkin/layers/pg.py)"
  type        = number
  default     = 1
}

variable "deck_enabled" {
  description = "Run the Deck Maker engine beside the middleware (a second container, 2 vCPU / 4 GB task). false drops the container and the middleware's NAPKIN_DECK_ENGINE_URL; build_deck then says the engine is off."
  type        = bool
  default     = true
}

variable "github_oidc_provider_arn" {
  description = "The account's existing token.actions.githubusercontent.com provider (staging's stack owns it; AWS allows one per account)"
  type        = string
}

variable "production_relay_url" {
  description = "The hackathon stack's relay_function_url: napkin-web proxies /production/api to it. Empty: no /production on UAT."
  type        = string
  default     = ""
}

variable "production_relay_secret_arn" {
  description = "The ARN of napkin-hackathon/TOKEN_SECRET (the hackathon stack's secret_ids output), which napkin-web signs X-Napkin-Identity with"
  type        = string
  default     = ""
  validation {
    condition     = (var.production_relay_secret_arn == "") == (var.production_relay_url == "")
    error_message = "production_relay_url and production_relay_secret_arn are set together, or neither"
  }
}

variable "production_service_key_arn" {
  description = "The ARN of napkin-hackathon/SERVICE_KEY (the hackathon stack's secret_ids output), which napkin-web calls the relay with (bearer plus signed user claim)"
  type        = string
  default     = ""
  validation {
    condition     = (var.production_service_key_arn == "") == (var.production_relay_url == "")
    error_message = "production_relay_url and production_service_key_arn are set together, or neither"
  }
}

variable "production_upload_origin" {
  description = "The S3 origin the relay's presigned upload links point at: the hackathon bucket on its regional endpoint. The Production page's CSP connect-src names it."
  type        = string
  default     = "https://napkin-hackathon-741448934623.s3.eu-west-1.amazonaws.com"
}

variable "production_media_base" {
  description = "The https base Production's pictures are served from: the hackathon stack's CloudFront address (its url output). napkin-web tells the tool in /api/session as media_base."
  type        = string
  default     = "https://d1kyxuk8u2ulz5.cloudfront.net"
}

variable "territory_enabled" {
  description = "Keep the Territories store (NAPKIN_TERRITORY_DATA) on EFS (features/territories-cloud.clan; owner, 2026-11-26). false: the task's scratch disk, wiped by every deploy."
  type        = bool
  default     = true
}

variable "territory_images" {
  description = "Ideation's Make pictures (run_ideation's frames steps; Runway frames for the greenlit campaigns) on UAT: NAPKIN_TERRITORY_IMAGES=1, a cap of USD 2.00 per document, and the Runway key as RUNWAYML_API_SECRET on the middleware. The owner, 2026-11-26: on, $2 per document; 2026-12-06: turn it on for Ideation (features/ideation-pictures.clan). Set false to roll back."
  type        = bool
  default     = true
}

variable "deck_render" {
  description = "The deck engine's render mode on UAT (modules/services deck_render). auto: the deck image's LibreOffice draws every deck, so the rendered-slide QA and the repair loop run (the Claude design layer; owner, 10 Dec 2026: option A first). Set web to roll back to the PowerPoint and web deck without LibreOffice."
  type        = string
  default     = "auto"
}

variable "deck_guard" {
  description = "Which checker looks at each generated deck picture on UAT (modules/services deck_guard). claude: Claude Haiku on Bedrock with the task role (UAT has no Ollama); a picture it cannot check is held for a person. Set auto to try a local Ollama model first."
  type        = string
  default     = "claude"
}

variable "deck_images" {
  description = "Allow paid Deck Maker pictures on UAT only (NAPKIN_DECK_IMAGES=1). The deck container reads the relay's Runway key as RUNWAYML_API_SECRET and is capped at deck_images_max_usd per deck. Set false to roll back."
  type        = bool
  default     = true
}

variable "deck_images_max_usd" {
  description = "Maximum lifetime Runway picture spend for one UAT deck (engine default is USD 2.50); set explicitly to keep the owner-approved cap at USD 2.00."
  type        = string
  default     = "2.00"
}

variable "runway_secret_name" {
  description = "The Secrets Manager secret holding the Runway key, read by name: the Production Tool relay's own (infra/envs/hackathon/secrets.tf), so UAT keeps one Runway key and no second copy. Read only when territory_images or deck_images is on."
  type        = string
  default     = "napkin-hackathon/RUNWAY_API_KEY"
}

variable "ideation_fable_project" {
  description = "The Bedrock project Ideation's Fable calls name (modules/services ideation_fable_project): napkin-fable in eu-west-1, aws_review retention, made by the owner 2026-12-06 (aws bedrock create-project). Empty: Fable calls fall back to Opus 5.5."
  type        = string
  default     = "proj_eu6ovs7konpcx6hbbxir"
}

variable "ideation_max_usd" {
  description = "The most one Ideation document may spend on Claude over its whole life (NAPKIN_TERRITORY_MAX_USD). Owner, 2026-12-10: 8.00, from UAT's documents (median 2.18, the most 6.87; the engine's default 3.00 would have stopped 2 of 5)."
  type        = string
  default     = "8.00"
}

variable "deck_max_usd" {
  description = "The most one deck run may spend on model calls on UAT (NAPKIN_DECK_MAX_USD). UAT ran 6.00, set by hand before 2026-12-10; kept here so applies do not lower it."
  type        = string
  default     = "6.00"
}
