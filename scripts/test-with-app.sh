#!/usr/bin/env bash
# Runs this repository's end-to-end plugin tests inside a Markdown Editor checkout,
# so plugins are installed and exercised by the real editor UI (Playwright + WebKit).
#
#   APP_DIR=../mdview scripts/test-with-app.sh [playwright args]
#
# APP_DIR must contain an installed Markdown Editor checkout (npm ci done).
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
app="$(cd "${APP_DIR:-$repo/../mdview}" && pwd)"
[ -f "$app/src/plugin-package.ts" ] || { echo "APP_DIR=$app is not a Markdown Editor checkout with .mdplugin support" >&2; exit 2; }
node "$repo/scripts/mdplugin.mjs" pack --all --out "$repo/dist" >/dev/null
target="$app/tests/external-plugins"
rm -rf "$target"; mkdir -p "$target"
trap 'rm -rf "$target"' EXIT
# Specs import the editor's fixtures and parser relative to its tests/ folder.
for spec in "$repo"/tests/*.spec.ts; do
  sed -e "s#from './fixtures'#from '../fixtures'#" -e "s#from '../src/#from '../../src/#" "$spec" > "$target/$(basename "$spec")"
done
cd "$app"
PLUGINS_REPO="$repo" npx playwright test tests/external-plugins "$@"
