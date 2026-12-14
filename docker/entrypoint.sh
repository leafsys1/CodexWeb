#!/bin/bash
set -euo pipefail
umask 077
# State and workspace contents are writable by the service user. Do not search
# them for commands while the entrypoint is still privileged.
service_path="$PATH"
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

fail() {
    printf 'CodexWeb container: %s\n' "$*" >&2
    exit 1
}

# Optional UID/GID mapping permits a bind-mounted workspace to remain owned by the
# host user. Only the dedicated state directories and container account are adjusted.
runtime_uid="${PUID:-1000}"
runtime_gid="${PGID:-1000}"
[[ "$runtime_uid" =~ ^[1-9][0-9]{0,8}$ ]] || fail "PUID must be a nonzero numeric user ID"
[[ "$runtime_gid" =~ ^[1-9][0-9]{0,8}$ ]] || fail "PGID must be a nonzero numeric group ID"

private_dirs=(
    /state
    /state/codex
    /state/codexweb
    /state/codexweb/dsh
    /state/codexweb/agy
    /state/dsh
    /state/agy
    /state/bin
    /state/user-data
    /tmp/codexweb-runtime
)
for directory in "${private_dirs[@]}"; do
    [[ ! -L "$directory" ]] || fail "State directory cannot be a symbolic link: $directory"
    mkdir -p "$directory" || fail "Cannot create $directory"
done

if [[ "$(id -u)" == 0 ]]; then
    if [[ "$(id -g node)" != "$runtime_gid" ]]; then
        if ! getent group "$runtime_gid" >/dev/null; then
            groupmod -g "$runtime_gid" node
        fi
        usermod -g "$runtime_gid" node
    fi
    if [[ "$(id -u node)" != "$runtime_uid" ]]; then
        if getent passwd "$runtime_uid" >/dev/null; then
            fail "PUID $runtime_uid belongs to another container account"
        fi
        usermod -u "$runtime_uid" node
    fi
    chown "$runtime_uid:$runtime_gid" /home/node
    for directory in "${private_dirs[@]}"; do
        chown --no-dereference "$runtime_uid:$runtime_gid" "$directory"
        chmod 0700 "$directory"
    done
    gosu_bin="$(command -v gosu)" || fail "gosu is not installed"
    runner=("$gosu_bin" "$runtime_uid:$runtime_gid")
else
    [[ "$(id -u)" == "$runtime_uid" && "$(id -g)" == "$runtime_gid" ]] ||
        fail "When using --user, its IDs must match PUID and PGID"
    runner=()
fi

"${runner[@]}" /usr/local/bin/node /opt/codexweb/docker/check-workspace-roots.mjs

# Native Google CLI configuration and OAuth state persist with the other agent state.
agy_state_link=/home/node/.gemini
if [[ -L "$agy_state_link" ]]; then
    [[ "$(readlink "$agy_state_link")" == /state/agy ]] ||
        fail "$agy_state_link must point to /state/agy"
elif [[ -e "$agy_state_link" ]]; then
    fail "$agy_state_link already exists and is not the persistent state link"
else
    "${runner[@]}" ln -s /state/agy "$agy_state_link"
fi

# Do not chown or chmod the workspace. The operator may have attached a real project.
if ! "${runner[@]}" test -d "${CC_WORKSPACE_ROOT:-/workspace}" ||
   ! "${runner[@]}" test -r "${CC_WORKSPACE_ROOT:-/workspace}" ||
   ! "${runner[@]}" test -x "${CC_WORKSPACE_ROOT:-/workspace}"; then
    fail "Workspace is not readable by UID $runtime_uid / GID $runtime_gid"
fi
if ! "${runner[@]}" test -w "${CC_WORKSPACE_ROOT:-/workspace}"; then
    printf 'CodexWeb container: workspace is read-only for UID %s / GID %s; file edits will fail. Adjust PUID/PGID or host mount permissions.\n' "$runtime_uid" "$runtime_gid" >&2
fi
for directory in "${private_dirs[@]}"; do
    "${runner[@]}" test -w "$directory" || fail "State directory not writable: $directory"
done

# Accept standard environment names from Clash or another local HTTP(S) proxy.
# Keep both cases identical because the CLI runtimes use different conventions.
export HTTP_PROXY="${HTTP_PROXY:-${http_proxy:-}}"
export http_proxy="$HTTP_PROXY"
export HTTPS_PROXY="${HTTPS_PROXY:-${https_proxy:-}}"
export https_proxy="$HTTPS_PROXY"
export ALL_PROXY="${ALL_PROXY:-${all_proxy:-}}"
export all_proxy="$ALL_PROXY"
merged_no_proxy="$(printf '%s,%s,localhost,127.0.0.1,::1,[::1]\n' "${NO_PROXY:-}" "${no_proxy:-}" | awk -F, '{for(i=1;i<=NF;i++){gsub(/^[[:space:]]+|[[:space:]]+$/, "", $i);if(length($i)&&!seen[$i]++){printf "%s%s",sep,$i;sep=","}}}')"
export NO_PROXY="$merged_no_proxy"
export no_proxy="$merged_no_proxy"
export NODE_USE_ENV_PROXY="${NODE_USE_ENV_PROXY:-1}"
export AGY_EXPECTED_ORIGIN="${AGY_EXPECTED_ORIGIN:-$CC_PUBLIC_ORIGIN}"
# HOME is the native service user's standard home, with the .gemini state link.
export HOME=/home/node

export PATH="$service_path"
cd /opt/codexweb/codexweb
exec "${runner[@]}" "$@"
