#!/usr/bin/env node
// tsc with its run sent as a trace (src/checks.ts). From source in a checkout (Node strips the types), from dist/
// when installed from a release.
import { existsSync } from "node:fs";

const source = new URL("../src/checks.ts", import.meta.url);
const { typecheck } = await import(existsSync(source) ? source.href : new URL("../dist/checks.js", import.meta.url).href);
process.exitCode = await typecheck(process.argv.slice(2));
