#!/usr/bin/env node
// The pre-commit check of the owner's pnpm repos (platform, Lantern, HodnyPes, Ebba): Prettier on the staged files
// (where the repo uses Prettier) and the typecheck of the packages they touch and those depending on them
// (scripts/affected.mjs --staged), so a commit doesn't break CI or the next agent's baseline. Typechecks look at
// the working tree, not only what's staged. Each repo's .githooks/pre-commit runs this file; turn it on with
// `git config core.hooksPath .githooks`. Skip it once with `git commit --no-verify` (a work-in-progress commit).

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const root = git("rev-parse", "--show-toplevel");
const staged = git("diff", "--cached", "--name-only", "--diff-filter=ACMR").split("\n").filter(Boolean);
if (!staged.length) process.exit(0);

let failed = false;

const prettier = join(root, "node_modules", ".bin", "prettier");
const usesPrettier = [".prettierrc", ".prettierrc.json", ".prettierrc.js", "prettier.config.js"].some((f) => existsSync(join(root, f)));
if (usesPrettier && existsSync(prettier)) {
  const files = staged.filter((f) => existsSync(join(root, f)));
  const check = spawnSync(prettier, ["--check", "--ignore-unknown", "--log-level", "warn", ...files], { cwd: root, encoding: "utf8" });
  if (check.status !== 0) {
    failed = true;
    process.stderr.write(`pre-commit: Prettier would change these staged files:\n${(check.stdout + check.stderr).trim()}\n`);
    process.stderr.write(`  fix: node_modules/.bin/prettier --write <files> (or pnpm format), then git add them\n\n`);
  }
} else if (usesPrettier) process.stderr.write("pre-commit: no node_modules here (a fresh worktree?): Prettier skipped\n");

if (existsSync(join(root, "node_modules"))) {
  const affected = new URL("./affected.mjs", import.meta.url).pathname;
  const typecheck = spawnSync(process.execPath, [affected, "--staged", "--quiet", "typecheck"], { cwd: root, stdio: "inherit" });
  if (typecheck.status !== 0) {
    failed = true;
    process.stderr.write("pre-commit: the typecheck failed (above). Fix it, or commit work in progress with --no-verify.\n");
  }
} else process.stderr.write("pre-commit: no node_modules here (a fresh worktree?): typecheck skipped\n");

process.exit(failed ? 1 : 0);
