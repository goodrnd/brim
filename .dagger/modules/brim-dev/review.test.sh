#!/usr/bin/env bash
# No model or network needed.
set -euo pipefail
cd "$(dirname "$0")"
export OPENCODE_API_KEY='test-credential-123456789'
pi-review() { printf '%s' "$reply"; return "$status_code"; }
export -f pi-review
export reply='**Verdict:** correct' status_code=0
[[ $(bash review.sh model subject) == "$reply" ]]
for reply in '' "prefix ${OPENCODE_API_KEY:5:12} suffix" "${OPENCODE_API_KEY: -12}"; do
  if output=$(bash review.sh model subject); then exit 1; fi
  [[ -z "$output" ]]
done
export reply='partial review' status_code=1
if output=$(bash review.sh model subject 2>/dev/null); then exit 1; fi
[[ -z "$output" ]]
# A failed attempt is resumed: the second call answers.
export calls; calls=$(mktemp)
pi-review() { echo x >> "$calls"; (( $(wc -l < "$calls") >= 2 )) && printf 'resumed'; }
export -f pi-review
[[ $(bash review.sh model subject 2>/dev/null) == resumed ]]
# An answer without text is not retried.
: > "$calls"
pi-review() { echo x >> "$calls"; return 3; }
export -f pi-review
if bash review.sh model subject 2>/dev/null; then exit 1; fi
[[ $(wc -l < "$calls") -eq 1 ]]
rm -f "$calls"
