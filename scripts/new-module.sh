#!/usr/bin/env bash
# scripts/new-module.sh <name> <description>: a module package with contract, schema and server entries.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
name=$1 desc=$2
"$root/scripts/scaffold.sh" modules "$name" "@hakeee/module-$name" "$desc" contract schema server
node -e '
const f=process.argv[1]; const p=require(f);
p.peerDependencies={"@hakeee/module-host":"^0.1.0","drizzle-orm":"^0.45.0",zod:"^4.0.0"};
p.dependencies={"@hakeee/module-kit":"workspace:*",...(p.dependencies||{})};
p.devDependencies={"@hakeee/testing":"workspace:*"};
p.scripts.generate="../../scripts/generate.sh '"$name"'";
require("fs").writeFileSync(f,JSON.stringify(p,null,2)+"\n")' "$root/modules/$name/package.json"
printf 'export * from "./contract.js";\n' > "$root/modules/$name/src/index.ts"
