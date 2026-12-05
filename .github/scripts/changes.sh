#!/usr/bin/env bash
set -euo pipefail

before=$1
after=$2
if [[ -z "$before" || "$before" =~ ^0+$ ]]; then
  before=$(git hash-object -t tree /dev/null)
fi

if git diff --quiet "$before" "$after" -- . \
  ':(exclude).github/**' ':(exclude)README.md' ':(exclude)docs/**' \
  ':(exclude)chit/**' ':(exclude)assets/**' ':(exclude).trivyignore.yaml' ':(exclude)VERSION'; then
  echo 'program=false' >> "$GITHUB_OUTPUT"
else
  status=$?
  test "$status" = 1 || exit "$status"
  echo 'program=true' >> "$GITHUB_OUTPUT"
fi
