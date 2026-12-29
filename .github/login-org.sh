#!/usr/bin/env bash
# login-org.sh <alias>: logs in from $AUTH_URL and masks the org's username, Id and My Domain name in every later log line.
# The logs are public. The values stay in $RUNNER_TEMP/org-identity, since a mask does not change an uploaded file.
set -euo pipefail
if [ -z "${AUTH_URL:-}" ]; then echo "Set the SF_TESTER_VALIDATION_AUTH_URL secret (sf org auth show-sfdx-auth-url)"; exit 1; fi
# A failed login can name the host in its message, so the host in the auth URL (after the last @) is masked first.
host=${AUTH_URL##*@}; host=${host#https://}; echo "::add-mask::${host%%.*}"
login=$(printf '%s' "$AUTH_URL" | sf org login sfdx-url --sfdx-url-stdin - --alias "$1" --json) || { jq -er '.message // empty' <<< "$login" || echo "The login failed with no message"; exit 1; }
jq -er '.result | [.username, .orgId[:15], (.instanceUrl // "" | split("/")[2] // "" | split(".")[0])]
  | if all(.[]; . != null and . != "") then .[] else error("the login result lacks a username, an org Id or an instance URL") end' \
  <<< "$login" > "$RUNNER_TEMP/org-identity"
sed 's/^/::add-mask::/' "$RUNNER_TEMP/org-identity"
