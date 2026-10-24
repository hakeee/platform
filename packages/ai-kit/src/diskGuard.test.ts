import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// This file is the one deliberate exception - the guard itself has to
// read the source tree to check it. Nothing under src/ other than this
// file may import node:fs (or "fs") - the library's whole point is that
// nothing it does ever touches disk, only network round trips held in
// memory. If a future change needs disk I/O, it doesn't belong in this
// package.
const FORBIDDEN_IMPORT = /from\s+["'](?:node:)?fs(?:\/promises)?["']/;

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(path);
    if (!entry.name.endsWith(".ts") || entry.name === "diskGuard.test.ts") return [];
    return [path];
  });
}

describe("nothing in src/ touches disk", () => {
  it("has no node:fs import outside this guard", () => {
    const offenders = listSourceFiles(new URL(".", import.meta.url).pathname).filter((path) =>
      FORBIDDEN_IMPORT.test(readFileSync(path, "utf8")),
    );

    expect(offenders).toEqual([]);
  });
});
