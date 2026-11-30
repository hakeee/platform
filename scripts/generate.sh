#!/usr/bin/env bash
# Generates drizzle migrations for every module with a schema (or the ones named):
#   scripts/generate.sh [module...]
# drizzle-kit asks about renamed columns interactively; run it under `script` if it does.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
mods=("$@")
[ ${#mods[@]} -eq 0 ] && mods=($(cd "$root/modules" && ls))
for m in "${mods[@]}"; do
  dir="$root/modules/$m"
  [ -f "$dir/src/schema.ts" ] || continue
  echo "== $m"
  (cd "$dir" && "$root/node_modules/.bin/drizzle-kit" generate --dialect sqlite --schema ./src/schema.ts --out ./migrations)
done
