#!/usr/bin/env bash
set -euo pipefail

(( ${#OPENCODE_API_KEY} >= 12 )) || { echo 'invalid review API key' >&2; exit 1; }
review=$(pi --print --no-session --no-approve --no-extensions \
  --model "$1" --tools read,grep,find,ls @rubric.md "${@:3}" \
  "Review $2. Read /review/pr.diff and the touched files in /src. Provide prioritized, actionable findings.")
[[ -n "$review" ]] || { echo 'pi returned an empty review' >&2; exit 1; }

# The read tool can see /proc/self/environ. Never export a review containing part of the key.
# shortcut: encoded or split leaks need a credential proxy, not a substring check.
for ((i = 0; i + 12 <= ${#OPENCODE_API_KEY}; i++)); do
  if [[ "$review" == *"${OPENCODE_API_KEY:i:12}"* ]]; then
    echo 'review contains part of OPENCODE_API_KEY; not exporting' >&2
    exit 1
  fi
done
printf '%s\n' "$review"
