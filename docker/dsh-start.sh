#!/usr/bin/env bash
# Launch only the native DSH loopback server. CodexWeb performs the native
# startup-token exchange; the token must never reach Docker's console logs.
set -euo pipefail
umask 077

if (( EUID == 0 )); then
  printf '%s\n' 'DSH must run as the container workspace user.' >&2
  exit 1
fi

export DSH_HOME="${DSH_HOME:-/state/dsh}"
workspace="${CC_WORKSPACE_ROOT:-/workspace}"
state_dir="${CC_DATA_DIR:-/state/codexweb}"
log_file="${CC_DSH_LOG_FILE:-"$state_dir/dsh/startup.log"}"
token_file="${CC_DSH_TOKEN_FILE:-"$state_dir/dsh/entry.url"}"
dsh_bin="${CC_DSH_BIN:-/opt/codexweb/dsh-runtime/node_modules/.bin/dsh}"

mkdir -p -- "$DSH_HOME" "$(dirname -- "$log_file")" "$(dirname -- "$token_file")"
test -d "$workspace"
test -x "$dsh_bin"

# Replace the per-process log and token file atomically. On a restart no
# credential from the previous DSH process should remain in the entry file.
fresh_private_file() {
  local target="$1" temporary
  temporary="$(mktemp -- "${target}.new.XXXXXX")"
  mv -fT -- "$temporary" "$target"
}
fresh_private_file "$log_file"
fresh_private_file "$token_file"

capture_output() {
  local line temporary
  local token_pattern='^dsh[[:space:]]+web:[[:space:]]+http://127\.0\.0\.1:3080/\?token=([A-Za-z0-9_-]{8,512})([[:space:]]|$)'
  exec 3>> "$log_file"
  while IFS= read -r line || [[ -n "$line" ]]; do
    # Diagnostics stay private; retain the startup token separately so the
    # gateway can still authenticate if the log later grows beyond its tail.
    printf '%s\n' "$line" >&3
    if [[ "$line" =~ $token_pattern ]] && [[ "$log_file" -ef /proc/self/fd/3 ]]; then
      temporary="$(mktemp -- "${token_file}.new.XXXXXX")"
      printf '%s\n' "${BASH_REMATCH[1]}" > "$temporary"
      mv -fT -- "$temporary" "$token_file"
    fi
  done
}

cd -- "$workspace"
patch_file="$(dirname -- "$(realpath -- "${BASH_SOURCE[0]}")")/dsh-codexweb/web.patch.yml"
exec "$dsh_bin" web --patch "$patch_file" --host 127.0.0.1 --port 3080 --no-open > >(capture_output) 2>&1
