#!/bin/bash
# This fixture is synthesized for a persistence smoke check, not an OAuth token.
set -euo pipefail
fixture=codexweb-synthetic-keyring-test
attributes=(codexweb-persistence-test test-v1)
case "${1:-}" in
  write)
    printf %s "$fixture" | timeout 20s secret-tool store --label='CodexWeb synthetic persistence test' "${attributes[@]}"
    ;;
  read)
    [[ "$(timeout 20s secret-tool lookup "${attributes[@]}")" == "$fixture" ]]
    ;;
  clear)
    timeout 20s secret-tool clear "${attributes[@]}"
    ;;
  *)
    printf 'Usage: check-keyring.sh write|read|clear\n' >&2
    exit 2
    ;;
esac
printf 'Synthetic keyring persistence check (%s) passed.\n' "$1"
