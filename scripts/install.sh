#!/bin/sh
set -eu
src=$(CDPATH= cd -P "$(dirname "$0")/.." && pwd)
target="$HOME/.gemini/config/plugins/codex-live"
force=no
while [ "$#" -gt 0 ]; do
  case "$1" in
    --target|--target-dir) target=${2:?Missing target directory}; shift 2 ;;
    --force) force=yes; shift ;;
    -h|--help) echo "Usage: sh scripts/install.sh [--target DIR] [--force]"; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done
command -v node >/dev/null || { echo "Install Node >= 22.5 first." >&2; exit 1; }
set -- plugin.json mcp_config.json rules assets bridge viewer/server.mjs viewer/dist/app.html \
  workspaces.example.json scripts/doctor.mjs README.md LICENSE
for item do
  [ -e "$src/$item" ] || { echo "Missing release component: $item" >&2; exit 1; }
done
case "$target" in /*) ;; *) target="$PWD/$target" ;; esac
if [ -L "$target" ] || { [ -e "$target" ] && [ "$force" != yes ]; }; then
  echo "Target exists. Use --force for a regular plugin directory." >&2
  exit 1
fi
mkdir -p "$target"
target=$(CDPATH= cd -P "$target" && pwd)
case "$target/" in "$src/"|"$src/bridge/"*|"$src/assets/"*|"$src/rules/"*)
  echo "Target overlaps the source bundle." >&2; exit 1 ;;
esac
for item in scripts viewer viewer/dist "$@"; do
  if [ -L "$target/$item" ]; then echo "Refusing symlink: $item" >&2; exit 1; fi
done
mkdir -p "$target/viewer/dist" "$target/scripts"
for item do
  cp -R "$src/$item" "$target/$(dirname "$item")/"
done
echo "Installed Codex Live in $target"
echo "Restart Antigravity, enable Codex Live, and open the same workspace in Antigravity and Codex."
echo "CLI-only users can register folders in workspaces.json or CODEX_BRIDGE_WORKSPACES."
node "$target/scripts/doctor.mjs"
