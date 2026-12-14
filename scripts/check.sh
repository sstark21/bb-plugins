#!/usr/bin/env bash
# Every check of this repository. CI and release.sh both run this script.
#   scripts/check.sh                 leaks, then every plugin in .bb/plugins.json
#   scripts/check.sh leaks           leaks only
#   scripts/check.sh <directory>...  leaks, then the named plugins
# PUBLISH_CHECK_FLAGS is passed to `bb plugin publish --check` (default: --offline).
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"

echo "== gitleaks"
gitleaks git --no-banner --redact .
echo "== private strings"
node scripts/check-leaks.mjs

[[ "${1:-}" == "leaks" ]] && exit 0

if [[ $# -gt 0 ]]; then
  plugins=("$@")
else
  plugins=()
  while IFS= read -r dir; do plugins+=("$dir"); done < <(
    node -p 'require("./.bb/plugins.json").plugins.map((p) => p.source.replace(/^\.\//, "")).join("\n")'
  )
fi

# shellcheck disable=SC2206 # flags are meant to split
publish_flags=(${PUBLISH_CHECK_FLAGS---offline})

for plugin in "${plugins[@]}"; do
  echo "== $plugin"
  (
    cd "$plugin"
    npm ci --no-audit --no-fund
    NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=4096}" npx --no-install tsc --noEmit -p .
    bun test
    bb plugin types --check .
    bb plugin build .
    bb plugin publish --check ${publish_flags[@]+"${publish_flags[@]}"} .
  )
done
echo "All checks passed."
