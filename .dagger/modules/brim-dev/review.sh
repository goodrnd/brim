#!/usr/bin/env bash
# Usage: review.sh <model> <prompt> [@file...]. Prints pi's reply, or fails without printing it.
set -euo pipefail

(( ${#OPENCODE_API_KEY} >= 12 )) || { echo 'invalid review API key' >&2; exit 1; }
# pi-review is durable: an attempt a crash or failed request cut off resumes from its saved state.
review='' attempt=1
until review=$(pi-review "$1" "$2" "${@:3}"); do
  code=$?
  # 2 (usage) and 3 (answered without text) would fail the same way again, and 3 would pay for a whole new review.
  (( code != 2 && code != 3 && attempt++ < 3 )) || { echo 'pi did not finish the review' >&2; exit 1; }
  echo "pi stopped; resuming (attempt $attempt)" >&2
  # A saved run that keeps failing may be what fails, so the last attempt starts over.
  if (( attempt == 3 )); then export REVIEW_FRESH=1; fi
done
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
