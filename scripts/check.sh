#!/usr/bin/env bash
# scripts/check.sh <libs|modules>/<name>: generate migrations (modules), run tests and typecheck one package.
set -uo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
dir="$root/$1"
[ -f "$dir/src/schema.ts" ] && "$root/scripts/generate.sh" "$(basename "$dir")" 2>&1 | grep -E "migration file|No schema changes|rror" 
cd "$dir"
timeout 150 "$root/node_modules/.bin/vitest" run 2>&1 | grep -E "Tests |FAIL|Error|Expected|Received|^\s+[-+] " | head -40
timeout 120 "$root/node_modules/.bin/tsc" -p tsconfig.json --noEmit 2>&1 | head -20
