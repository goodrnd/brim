#!/usr/bin/env bash
# No model or network needed.
set -euo pipefail
cd "$(dirname "$0")"
export OPENCODE_API_KEY='test-credential-123456789'
pi() { printf '%s' "$reply"; return "$status_code"; }
export -f pi
export reply='**Verdict:** correct' status_code=0
[[ $(bash review.sh model subject) == "$reply" ]]
for reply in '' "prefix ${OPENCODE_API_KEY:5:12} suffix" "${OPENCODE_API_KEY: -12}"; do
  if output=$(bash review.sh model subject); then exit 1; fi
  [[ -z "$output" ]]
done
export reply='partial review' status_code=1
if output=$(bash review.sh model subject); then exit 1; fi
[[ -z "$output" ]]
