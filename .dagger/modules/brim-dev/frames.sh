#!/usr/bin/env bash
# Turn each evidence file into JPEG frames the model can read: one for an image, six spread over a video.
# Usage: frames.sh <dossier> <out dir>
set -euo pipefail
shopt -s nullglob
mkdir -p "$2"
# The files come from links in a PR body. The whitelist keeps a playlist from making ffmpeg fetch URLs.
safe=(-v error -protocol_whitelist file)
for file in "$1"/evidence/*; do
  name=$(basename "$file")
  seconds=$(ffprobe "${safe[@]}" -show_entries format=duration -of csv=p=0 "$file" || true)
  filter='' count=1
  if [[ "$seconds" =~ ^[0-9]+(\.[0-9]+)?$ ]] && awk "BEGIN { exit !($seconds > 1) }"; then
    filter="fps=6/$seconds," count=6
  fi
  ffmpeg "${safe[@]}" -i "$file" -vf "${filter}scale='min(1280,iw)':-2" -frames:v "$count" "$2/$name-%d.jpg" ||
    echo "skipped unreadable evidence $name" >&2
done
