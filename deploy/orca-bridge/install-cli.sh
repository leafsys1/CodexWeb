#!/bin/sh
# Run from the installed Orca bridge directory, after updating the bridge.
set -eu
umask 077
dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
bin="${XDG_BIN_HOME:-$HOME/.local/bin}"
target="$dir/collab-task.mjs"
link="$bin/collab-task"
test -x "$target"
mkdir -p "$bin"
if [ -e "$link" ] || [ -L "$link" ]; then
  if [ -L "$link" ] && [ "$(readlink -f "$link")" = "$target" ]; then exit 0; fi
  printf '%s\n' "The existing collab-task command points elsewhere. Left unchanged." >&2
  exit 1
fi
ln -s "$target" "$link"
