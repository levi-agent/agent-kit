#!/usr/bin/env bash
# Local check before a PR: the public-content scan and the unit tests.
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/check-public.mjs
npm test

# Orca plugins (orca/plugins) test only through Orca's own runner, so only where the Orca CLI is
# (the Mac mini); CI has none. Each plugin's tests, then its panel scenarios and manifest.
ORCA_CLI="${ORCA:-/Applications/Orca.app/Contents/Resources/bin/orca}"
if [ -x "$ORCA_CLI" ]; then
  for plugin in orca/plugins/*/; do
    for step in test check validate; do
      # A flaky run gets one more try; only a second failure fails the gate (and prints its output).
      "$ORCA_CLI" plugin "$step" "$plugin" >/dev/null 2>&1 || "$ORCA_CLI" plugin "$step" "$plugin" || exit 1
    done
  done
  # Each company's published theme (orca/themes, agent-kit orca theme --publish): content only, so validate.
  for theme in orca/themes/*/; do
    [ -f "$theme/orca-plugin.json" ] || continue
    "$ORCA_CLI" plugin validate "$theme" >/dev/null 2>&1 || "$ORCA_CLI" plugin validate "$theme" || exit 1
  done
else
  echo "gates: Orca CLI not found, plugin tests skipped"
fi
