#!/usr/bin/env bash
set -euo pipefail

before=$1
after=$2
if [[ -z "$before" || "$before" =~ ^0+$ ]]; then
  before=$(git hash-object -t tree /dev/null)
fi

server=false
android=false

if ! git diff --quiet "$before" "$after" -- . \
  ':(exclude).github/**' ':(exclude)README.md' ':(exclude)docs/**' \
  ':(exclude)chit/**' ':(exclude)assets/**' ':(exclude).trivyignore.yaml' \
  ':(exclude)VERSION' ':(exclude)android/**'; then
  server=true
fi

if ! git diff --quiet "$before" "$after" -- android; then
  android=true
fi

program=false
if [[ "$server" == true || "$android" == true ]]; then
  program=true
fi

echo "server=$server" >> "$GITHUB_OUTPUT"
echo "android=$android" >> "$GITHUB_OUTPUT"
echo "program=$program" >> "$GITHUB_OUTPUT"
