#!/usr/bin/env bash
# The project's checks. The agent must get this green before it can finish (FR-6).
set -euo pipefail
echo "== typecheck"; npm run --silent typecheck
echo "== tests";     npm run --silent test
echo "== build";     npm run --silent build
echo "== boot";      node scripts/boot-check.mjs
echo "All checks passed."
