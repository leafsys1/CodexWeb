#!/usr/bin/env bash
# One bounded runtime installation attempt. The supervisor retries on failure.
set -euo pipefail
umask 077

agy_bin="${AGY_BIN:-/state/bin/agy}"
if [[ "$agy_bin" != /* ]]; then
  printf '[AGY] AGY_BIN must be an absolute path.\n' >&2
  exit 1
fi

verify_agy() {
  local binary="$1" version
  [[ -f "$binary" && -x "$binary" ]] || return 1
  version="$(timeout 15s "$binary" --version 2>/dev/null)" || return 1
  [[ "$version" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+([-+][A-Za-z0-9.-]+)?$ ]] || return 1
  timeout 15s "$binary" acp --help >/dev/null 2>&1 || return 1
  printf '[AGY] CLI %s supports ACP.\n' "$version"
}

if verify_agy "$agy_bin"; then
  exit 0
fi

target_dir="$(dirname -- "$agy_bin")"
mkdir -p -- "$target_dir"
stage="$(mktemp -d "$target_dir/.agy-install.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

# The official installer selects a native package for the platform, validates its
# SHA512 against Google's release manifest, and extracts only the agy binary.
# Do not persist the installer output: network errors can contain proxy details.
printf '[AGY] Downloading the official installation script.\n'
if ! curl --fail --silent --show-error --location --proto '=https' \
    --proto-redir '=https' --connect-timeout 15 --max-time 120 --retry 2 \
    https://antigravity.google/cli/install.sh -o "$stage/install.sh" 2>/dev/null; then
  printf '[AGY] Official installer download failed. Check HTTPS connectivity and proxy settings; will retry.\n' >&2
  exit 1
fi

printf '[AGY] Installing CLI from Google and verifying the release checksum.\n'
if ! timeout --signal=TERM --kill-after=10s 900s \
    bash "$stage/install.sh" --dir "$stage" >"$stage/install.log" 2>&1; then
  printf '[AGY] Official installation failed or timed out. Check network access to Google release servers and writable /state; will retry.\n' >&2
  exit 1
fi

if ! verify_agy "$stage/agy"; then
  printf '[AGY] Installed binary failed the version or ACP check; will retry.\n' >&2
  exit 1
fi
# Keep an existing binary until a replacement has passed both checks.
chmod 700 "$stage/agy"
mv -fT -- "$stage/agy" "$agy_bin"
printf '[AGY] Runtime installation complete.\n'
