variable "name" {
  description = "Prefix for every resource, e.g. napkin-staging"
  type        = string
}

variable "kms_key_arn" {
  description = "The customer key that encrypts the session secret (and the claim secret)"
  type        = string
}

variable "deletion_protection" {
  description = "Refuse to delete the user pool (on for anything with real accounts)"
  type        = bool
  default     = true
}

variable "temporary_password_validity_days" {
  description = "How long an admin-made temporary password stays good, in days (the pool's password_policy; an in-place update). A week by default; UAT keeps 90 so a blank-password claim does not run out (features/uat-password-sign-in.clan)."
  type        = number
  default     = 7
  validation {
    condition     = var.temporary_password_validity_days >= 1 && var.temporary_password_validity_days <= 365
    error_message = "temporary_password_validity_days is 1 to 365"
  }
}

variable "claim_secret" {
  description = "Make the claim secret (NAPKIN_CLAIM_SECRET): for a stack whose napkin-web keeps the People list under cognito (services web_people_list). Off: nothing is made."
  type        = bool
  default     = false
}

variable "usage_key" {
  description = "Make the spend key (NAPKIN_USAGE_KEY) that napkin-web and the middleware share for spend caps (features/spend-caps.clan). Off: nothing is made."
  type        = bool
  default     = false
}
