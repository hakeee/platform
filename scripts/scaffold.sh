#!/usr/bin/env bash
# scripts/scaffold.sh <libs|modules|tools> <dir> <@scope/name> <description> [subpath...]
set -euo pipefail
kind=$1 dir=$2 name=$3 desc=$4; shift 4
root=$(cd "$(dirname "$0")/.." && pwd)
p="$root/$kind/$dir"
mkdir -p "$p/src"
exports='".": { "types": "./src/index.ts", "development": "./src/index.ts", "default": "./dist/index.js" }'
pub='".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" }'
for sub in "$@"; do
  exports="$exports, \"./$sub\": { \"types\": \"./src/$sub.ts\", \"development\": \"./src/$sub.ts\", \"default\": \"./dist/$sub.js\" }"
  pub="$pub, \"./$sub\": { \"types\": \"./dist/$sub.d.ts\", \"default\": \"./dist/$sub.js\" }"
done
cat > "$p/package.json" <<JSON
{
  "name": "$name",
  "version": "0.1.0",
  "description": "$desc",
  "type": "module",
  "license": "MIT",
  "exports": { $exports },
  "files": ["dist", "migrations", "!dist/**/*.test.*"],
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "typecheck": "otel-tsc -p tsconfig.json --noEmit",
    "test": "vitest run"
  },
  "publishConfig": { "exports": { $pub } },
  "repository": { "type": "git", "url": "git+https://github.com/hakeee/platform.git", "directory": "$kind/$dir" }
}
JSON
cat > "$p/tsconfig.json" <<JSON
{ "extends": "../../tsconfig.base.json", "compilerOptions": { "noEmit": true }, "include": ["src"] }
JSON
cat > "$p/tsconfig.build.json" <<JSON
{ "extends": "../../tsconfig.base.json", "compilerOptions": { "outDir": "dist", "rootDir": "src" }, "include": ["src"], "exclude": ["src/**/*.test.ts", "src/**/*.test.tsx"] }
JSON
cat > "$p/vitest.config.ts" <<'TS'
export { default } from "../../vitest.shared.js";
TS
