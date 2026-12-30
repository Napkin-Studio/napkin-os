#!/usr/bin/env bash
# Make studio accounts in the Cognito user pool: `user@agency`, a display
# name, and a temporary password (the first sign-in asks for a new one).
# Accounts that already exist are left as they are.
# For environments that sign in with passwords (web_auth = cognito; UAT since
# features/uat-password-sign-in.clan). Staging signs in from the roster itself
# (web_auth = roster), with no pool accounts needed, until it is cut over.
#
# Modes:
#
#   AWS_PROFILE=napkin ./create-users.sh claim user@agency [...]
#     The short way, UAT: one or more people from the People list sign in once
#     with a BLANK password and choose their own. Finds UAT's pool
#     (napkin-uat-studio) and claim secret (napkin-uat/web/claim-secret) itself
#     and takes each display name from accounts.uat.tsv beside this script (else
#     the handle). A missing account is made with the derived temporary password;
#     an existing one has it set again (--claim and --claim --reset below, in one).
#     NAPKIN_STACK=<name> points it at another stack's pool and secret.
#     The server still decides: a person whose claim on the People list is
#     closed (they signed in already) is refused a blank password; use --reset
#     --out for them.
#
#   AWS_PROFILE=napkin ./create-users.sh <user-pool-id> accounts.tsv
#     As always: makes the missing accounts and prints each temporary password
#     once, on the terminal.
#
#   AWS_PROFILE=napkin ./create-users.sh --out <file> <user-pool-id> accounts.tsv
#     New people (and engineer@napkin, the admin, who is never claimable): the
#     same, but the temporary passwords go only to <file> (made with mode 600
#     before anything is written; refused if it already exists or is inside a
#     git checkout). The terminal shows names only.
#
#   AWS_PROFILE=napkin ./create-users.sh --claim --claim-secret-id <id> <user-pool-id> accounts.tsv
#     People flagged claimable on the People list (claimable == true): makes
#     each missing account with the temporary password napkin-web derives from
#     the claim secret (HMAC-SHA256 of the lower-case handle; see derive_temp),
#     so the person signs in once with a BLANK password and chooses their own.
#     Nobody is handed a password. <id> is required: the stack's
#     "<name>/web/claim-secret" (UAT: napkin-uat/web/claim-secret); it must be
#     the secret of the stack whose pool you name. Read from Secrets Manager,
#     never printed; the terminal shows names only. Existing accounts are left.
#
#   AWS_PROFILE=napkin ./create-users.sh --claim --reset --claim-secret-id <id> <user-pool-id> user@agency [...]
#     The same derived temporary password set on EXISTING named accounts
#     (admin-set-user-password without --permanent): for a claimable person
#     whose account was made earlier, or whose derived password ran out.
#     Names only on the terminal.
#
#   AWS_PROFILE=napkin ./create-users.sh --reset --out <file> <user-pool-id> user@agency [...]
#     A fresh random temporary password for each named existing account (an
#     expired one, a forgotten password): admin-set-user-password without
#     --permanent, so Cognito asks for a new one at the next sign-in.
#     Passwords go only to <file>.
#
#   UAT_MOCK_PASSWORD=... AWS_PROFILE=napkin ./create-users.sh --permanent-from-env UAT_MOCK_PASSWORD <user-pool-id> user@agency [...]
#     The UAT suite's accounts: makes each missing named account (SUPPRESS, a
#     random temporary password nobody sees), then sets the value of the named
#     environment variable as its PERMANENT password (admin-set-user-password
#     --permanent). Refused if the variable is unset or under 10 characters;
#     the value is never printed. The mocks (MOCKS in app/uat/helpers.ts, and
#     mock@napkin) share UAT_MOCK_PASSWORD (secret napkin-uat/uat-suite/mock-password);
#     engineer@napkin gets UAT_ADMIN_PASSWORD (napkin-uat/uat-suite/admin-password).
#     A person creates both secrets; infra/README.md has the runbook.
#
#   ./create-users.sh --self-test
#     Checks derive_temp against the fixed, made-up test vector (no AWS call).
#
# Privacy rules:
#   - A person runs this, on their own machine, never an agent.
#   - The --out file lives outside any repository (the script refuses a path
#     inside a git checkout). Hand each person their own line by a private
#     channel, then delete the file.
#   - No email attribute, no email sent (SUPPRESS): accounts carry a name only.
#   - Passwords are passed to the aws CLI as arguments, as before, and the
#     claim secret to openssl: run it where no one else shares the machine.
#   - UAT is plain HTTP: throwaway passwords only there.
#
# accounts.tsv: one account per line, `user@agency<TAB>Display name`.
# Lines starting with # are skipped. For --claim, from the People list: sign in
# to the studio as an admin, save GET /api/admin/people as people.json (outside
# the repository), and keep only the claimable, active rows, id and name (the
# admin, engineer@napkin, is never flagged; make it with --out):
#
#   jq -r '.people[] | select(.claimable == true and .removed_at == null) | [.id, (.name // .id)] | @tsv' people.json > accounts.tsv
set -euo pipefail

# The first-sign-in temporary password for a handle (features/uat-password-sign-in.clan,
# contract C1): "Napkin-" + the first 16 hex characters of
# HMAC-SHA256(key = the claim secret as given, message = the trimmed, lower-case
# handle) + "7". napkin-web computes the same; both must agree byte for byte.
derive_temp() {
  local secret="$1" handle="$2" mac
  handle="${handle#"${handle%%[![:space:]]*}"}"
  handle="${handle%"${handle##*[![:space:]]}"}"
  handle="$(printf '%s' "$handle" | tr '[:upper:]' '[:lower:]')"
  mac="$(printf '%s' "$handle" | openssl dgst -sha256 -hmac "$secret" | awk '{print $NF}' | cut -c1-16)"
  [[ "$mac" =~ ^[0-9a-f]{16}$ ]] || { echo "openssl gave no HMAC" >&2; return 1; }
  printf 'Napkin-%s7' "$mac"
}

# The display name for a handle from accounts.uat.tsv beside this script (the
# list UAT's People page was seeded from), else the handle itself.
name_for() {
  local file name
  file="$(dirname "$0")/accounts.uat.tsv"
  name="$(awk -F'\t' -v h="$1" '$1 !~ /^#/ && tolower($1) == h { print $2; exit }' "$file" 2>/dev/null)"
  printf '%s' "${name:-$1}"
}

self_test() {
  # A made-up secret, safe to commit; the expected value is fixed in the contract.
  local want="Napkin-daa8bdb1a95430517" h got
  for h in "mock@napkin" "Mock@Napkin" "  Mock@Napkin "; do
    got="$(derive_temp "test-claim-secret-not-real" "$h")" || got=""
    if [[ "$got" != "$want" ]]; then
      echo "self-test: FAILED for handle '$h'" >&2
      exit 1
    fi
  done
  # `claim user@agency` names the account from accounts.uat.tsv, else the handle
  [[ "$(name_for "mock@napkin")" == "Mock tester" ]] || { echo "self-test: FAILED: name_for mock@napkin" >&2; exit 1; }
  [[ "$(name_for "nobody@nowhere")" == "nobody@nowhere" ]] || { echo "self-test: FAILED: name_for falls back to the handle" >&2; exit 1; }
  echo "self-test: ok"
  exit 0
}

usage() {
  sed -n "$(grep -n '^# Modes:' "$0" | cut -d: -f1),/^# Privacy rules:/p" "$0" >&2
  exit 2
}

claim=""
reset=""
out=""
perm_var=""
claim_secret_id=""
quick=""
if [[ "${1:-}" == claim ]]; then
  quick=1
  shift
  [[ $# -gt 0 && "$1" != --* ]] || { echo "claim needs the accounts: ./create-users.sh claim user@agency [...]" >&2; exit 2; }
fi
while [[ -z "$quick" && $# -gt 0 && "$1" == --* ]]; do
  case "$1" in
    --self-test) self_test ;;
    --out)
      out="${2:?--out needs a file}"
      shift 2 ;;
    --claim)
      claim=1
      shift ;;
    --claim-secret-id)
      claim_secret_id="${2:?--claim-secret-id needs a secret id}"
      shift 2 ;;
    --reset)
      reset=1
      shift ;;
    --permanent-from-env)
      perm_var="${2:?--permanent-from-env needs an environment variable name}"
      shift 2 ;;
    --) shift; break ;;
    *) usage ;;
  esac
done

refuse() { echo "$1" >&2; exit 2; }
if [[ -n "$quick" ]]; then
  mode=claim-quick
elif [[ -n "$perm_var" ]]; then
  [[ -z "$claim$reset$out" ]] || refuse "--permanent-from-env goes alone (no --claim, --reset or --out)"
  mode=permanent
elif [[ -n "$claim" ]]; then
  [[ -z "$out" ]] || refuse "--claim hands out no passwords: drop --out"
  [[ -n "$claim_secret_id" ]] || refuse "--claim needs --claim-secret-id <id>, the secret of the stack whose pool you name (UAT: napkin-uat/web/claim-secret)"
  if [[ -n "$reset" ]]; then mode=claim-reset; else mode=claim; fi
elif [[ -n "$reset" ]]; then
  [[ -n "$out" ]] || refuse "--reset needs --out <file>: passwords never go to the terminal"
  mode=reset
else
  mode=make
fi
[[ -z "$claim_secret_id" || -n "$claim" ]] || refuse "--claim-secret-id goes with --claim"

if [[ "$mode" == claim-quick ]]; then
  # The stack's pool and claim secret by name, so the person passes only handles.
  stack="${NAPKIN_STACK:-napkin-uat}"
  pool="$(aws cognito-idp list-user-pools --max-results 60 \
    --query "UserPools[?Name=='${stack}-studio'].Id | [0]" --output text)"
  [[ "$pool" =~ ^[a-z0-9-]+_[A-Za-z0-9]+$ ]] || { echo "refused: no user pool named ${stack}-studio (is AWS_PROFILE set and the SSO login fresh?)" >&2; exit 1; }
  claim_secret_id="${stack}/web/claim-secret"
else
  pool="${1:?user pool id (terraform output cognito_user_pool_id)}"
  shift
fi

# The --out file: refused if it exists or sits inside a git checkout; made
# empty with mode 600 before any password is written to it.
if [[ -n "$out" ]]; then
  if [[ -e "$out" ]]; then
    echo "refused: $out already exists (pick a new file; never overwrite one)" >&2
    exit 1
  fi
  outdir="$(dirname "$out")"
  [[ -d "$outdir" ]] || { echo "refused: no folder $outdir" >&2; exit 1; }
  if git -C "$outdir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "refused: $out is inside a git checkout; put it outside any repository" >&2
    exit 1
  fi
  (umask 077 && set -o noclobber && : > "$out")
  chmod 600 "$out"
fi

valid_handle() {
  [[ "$1" =~ ^[a-z0-9._-]+@[a-z0-9][a-z0-9-]*$ ]] && return 0
  echo "skip: $1 is not user@agency (lower case, no dot after the agency)" >&2
  return 1
}

exists() {
  aws cognito-idp admin-get-user --user-pool-id "$pool" --username "$1" >/dev/null 2>&1
}

create() { # user name temp
  aws cognito-idp admin-create-user \
    --user-pool-id "$pool" \
    --username "$1" \
    --temporary-password "$3" \
    --message-action SUPPRESS \
    --user-attributes Name=name,Value="$2" >/dev/null
}

# The claim secret, read once from Secrets Manager into a variable; never printed.
read_claim_secret() {
  secret="$(aws secretsmanager get-secret-value --secret-id "$claim_secret_id" --query SecretString --output text)"
  if [[ ${#secret} -lt 32 ]]; then
    echo "refused: the claim secret $claim_secret_id is missing or shorter than 32 characters" >&2
    exit 1
  fi
}

case "$mode" in
  claim-quick)
    read_claim_secret
    for user in "$@"; do
      user="$(printf '%s' "$user" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
      valid_handle "$user" || continue
      # The People list is the gate: someone who is not on it (or was added after
      # passwords came in, so was never flagged claimable) is refused whatever the
      # pool holds. accounts.uat.tsv is what the list was seeded from.
      if [[ "$(name_for "$user")" == "$user" && -z "${NAPKIN_CLAIM_UNLISTED:-}" ]]; then
        echo "not made: $user is not in accounts.uat.tsv, so the server will most likely refuse a blank password:" >&2
        echo "  only people on the People list when passwords came in are claimable. For someone new, add them on" >&2
        echo "  the People page, then ./create-users.sh --out <file> <pool-id> <tsv> and hand over the temporary password." >&2
        echo "  (Added on the People page before passwords came in? Rerun with NAPKIN_CLAIM_UNLISTED=1.)" >&2
        continue
      fi
      temp="$(derive_temp "$secret" "$user")"
      if exists "$user"; then
        aws cognito-idp admin-set-user-password \
          --user-pool-id "$pool" \
          --username "$user" \
          --password "$temp" >/dev/null
        echo "claim reset: $user (signs in once with a blank password, if their claim on the People list is still open)"
      else
        create "$user" "$(name_for "$user")" "$temp"
        echo "claim: $user as $(name_for "$user") (signs in once with a blank password)"
      fi
    done
    unset secret temp
    ;;

  reset)
    [[ $# -gt 0 ]] || { echo "--reset needs the accounts to reset: user@agency ..." >&2; exit 2; }
    for user in "$@"; do
      valid_handle "$user" || continue
      if ! exists "$user"; then
        echo "missing: $user (no account; make it without --reset)" >&2
        continue
      fi
      temp="Napkin-$(openssl rand -hex 8)7"
      aws cognito-idp admin-set-user-password \
        --user-pool-id "$pool" \
        --username "$user" \
        --password "$temp" >/dev/null
      printf '%s\t%s\t(temporary; changed at first sign-in)\n' "$user" "$temp" >> "$out"
      echo "reset: $user"
    done
    echo "temporary passwords are in $out: hand them over privately, then delete it"
    ;;

  claim)
    file="${1:?accounts file: user@agency<TAB>Display name}"
    read_claim_secret
    while IFS=$'\t' read -r user name; do
      [[ -z "${user// }" || "$user" == \#* ]] && continue
      user="$(printf '%s' "$user" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
      valid_handle "$user" || continue
      if exists "$user"; then
        echo "exists: $user"
        continue
      fi
      temp="$(derive_temp "$secret" "$user")"
      create "$user" "${name:-$user}" "$temp"
      echo "claim: $user (signs in once with a blank password)"
    done < "$file"
    unset secret temp
    ;;

  claim-reset)
    [[ $# -gt 0 ]] || { echo "--claim --reset needs the accounts: user@agency ..." >&2; exit 2; }
    read_claim_secret
    for user in "$@"; do
      user="$(printf '%s' "$user" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
      valid_handle "$user" || continue
      if ! exists "$user"; then
        echo "missing: $user (no account; make it with --claim)" >&2
        continue
      fi
      temp="$(derive_temp "$secret" "$user")"
      aws cognito-idp admin-set-user-password \
        --user-pool-id "$pool" \
        --username "$user" \
        --password "$temp" >/dev/null
      echo "claim reset: $user (signs in once with a blank password)"
    done
    unset secret temp
    ;;

  permanent)
    [[ "$perm_var" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || refuse "--permanent-from-env takes a variable name, not a value"
    value="${!perm_var:-}"
    if [[ ${#value} -lt 10 ]]; then
      echo "refused: $perm_var is unset or shorter than 10 characters" >&2
      exit 1
    fi
    [[ "$value" =~ [0-9] ]] || { echo "refused: the pool needs a number in $perm_var" >&2; exit 1; }
    [[ $# -gt 0 ]] || { echo "--permanent-from-env needs the accounts: user@agency ..." >&2; exit 2; }
    for user in "$@"; do
      valid_handle "$user" || continue
      if ! exists "$user"; then
        create "$user" "$user" "Napkin-$(openssl rand -hex 8)7"
        echo "made: $user"
      fi
      aws cognito-idp admin-set-user-password \
        --user-pool-id "$pool" \
        --username "$user" \
        --password "$value" \
        --permanent >/dev/null
      echo "permanent: $user (password from $perm_var)"
    done
    unset value
    ;;

  make)
    file="${1:?accounts file: user@agency<TAB>Display name}"
    while IFS=$'\t' read -r user name; do
      [[ -z "${user// }" || "$user" == \#* ]] && continue
      valid_handle "$user" || continue
      if exists "$user"; then
        echo "exists: $user"
        continue
      fi
      # 16 characters with a letter and a number: the pool's rule, and enough
      temp="Napkin-$(openssl rand -hex 6)7"
      create "$user" "${name:-$user}" "$temp"
      if [[ -n "$out" ]]; then
        printf '%s\t%s\t(temporary; changed at first sign-in)\n' "$user" "$temp" >> "$out"
        echo "made: $user"
      else
        printf '%s\t%s\t(temporary; changed at first sign-in)\n' "$user" "$temp"
      fi
    done < "$file"
    if [[ -n "$out" ]]; then
      echo "temporary passwords are in $out: hand them over privately, then delete it"
    fi
    ;;
esac
