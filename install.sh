#!/usr/bin/env bash
# Symlink the criti skill into the user's Claude Code skills directory.
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)/skills/criti"
dest="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/criti"
mkdir -p "$(dirname "$dest")"
if [ -e "$dest" ] && [ ! -L "$dest" ]; then
  echo "refusing to replace $dest: it exists and is not a symlink" >&2
  exit 1
fi
ln -sfn "$src" "$dest"
echo "installed: $dest -> $src"
