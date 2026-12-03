#!/usr/bin/env bash
# Save what the merge check reads about a PR: pr.json and the media linked under "## Evidence".
# Usage: collect.sh <pr number> <dir>. Needs gh, jq and curl.
set -euo pipefail
[[ "${1:-}" =~ ^[1-9][0-9]*$ && -n "${2:-}" ]] || { echo 'usage: collect.sh <pr number> <dir>' >&2; exit 1; }
mkdir -p "$2/evidence"

# shortcut: the newest 100 comments and threads, paginate when a PR outgrows that.
gh api graphql -F owner='{owner}' -F name='{repo}' -F number="$1" --jq .data.repository.pullRequest -f query='
  query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        number title body baseRefOid headRefOid
        baseRepository { nameWithOwner }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
        comments(last: 100) { nodes { author { __typename login } authorAssociation body } }
        reviewThreads(last: 100) {
          nodes { isResolved path comments(first: 20) { nodes { author { login } authorAssociation body } } }
        }
      }
    }
  }' > "$2/pr.json"

# The links are untrusted, so only GitHub uploads and files of this repo are fetched, and never with the token.
# shortcut: uploads to a private repo need a signed-in session, add auth when the repo goes private.
repo=$(jq -r .baseRepository.nameWithOwner "$2/pr.json")
n=0
while read -r url; do
  n=$((n + 1))
  file=$(printf '%s/evidence/%02d' "$2" "$n")
  curl -fsSL --proto '=https' --proto-redir '=https' --max-redirs 3 --max-filesize 52428800 --max-time 120 \
    -o "$file" "${url/\/blob\///raw/}" || { rm -f "$file"; echo "could not fetch evidence $n" >&2; }
done < <(jq -r .body "$2/pr.json" | awk '/^## Evidence[[:space:]]*$/ {on = 1; next} /^## / {on = 0} on' |
  { grep -oE "https://github\.com/(user-attachments/assets/[0-9a-f-]+|$repo/(blob|raw)/[A-Za-z0-9._/-]+)" || true; } |
  awk '!seen[$0]++' | head -n 6)
