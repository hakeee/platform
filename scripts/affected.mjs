#!/usr/bin/env node
// Runs a script only in the workspace packages a change touches and in those depending on them, with the output
// kept in a file and only what failed printed: fewer runs, and a short answer instead of thousands of lines.
//
//   node scripts/affected.mjs typecheck test          what the uncommitted work touches (else the last commit)
//   node scripts/affected.mjs --since master test      what this branch changed since master
//   node scripts/affected.mjs --staged typecheck       what's staged (the pre-commit hook)
//   node scripts/affected.mjs --all typecheck          every package
//
// Works in any pnpm workspace of the owner's (platform, Lantern, HodnyPes, Ebba): it reads pnpm-workspace.yaml's
// package globs and each package's scripts itself and runs them with the package's and the root's
// node_modules/.bin on PATH, as pnpm would, so it needs no pnpm (git hooks, outside nix-shell). Packages without
// the script are skipped. The full output is in /tmp/affected-<repo>-<script>.log (not $TMPDIR: nix-shell deletes its
// own when it exits, taking the log with it).

import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, cpus } from "node:os";
import { basename, delimiter, dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";

const { values, positionals: scripts } = parseArgs({
  allowPositionals: true,
  options: {
    since: { type: "string" },
    staged: { type: "boolean" },
    all: { type: "boolean" },
    jobs: { type: "string" },
    quiet: { type: "boolean", short: "q" },
    help: { type: "boolean", short: "h" },
  },
});
if (values.help || !scripts.length) {
  process.stdout.write(
    readFileSync(new URL(import.meta.url), "utf8")
      .split("\n")
      .slice(1, 15)
      .map((l) => l.replace(/^\/\/ ?/, ""))
      .join("\n") + "\n",
  );
  process.exit(values.help ? 0 : 2);
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const root = git("rev-parse", "--show-toplevel");
const repo = basename(
  git("rev-parse", "--path-format=absolute", "--git-common-dir")
    .replace(/\/\.git$/, "")
    .replace(/\.git$/, ""),
);

// ── The workspace ──────────────────────────────────────────────────────────────

function workspaceGlobs() {
  const file = join(root, "pnpm-workspace.yaml");
  if (!existsSync(file)) return ["."];
  const globs = [];
  let inPackages = false;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (/^packages:\s*$/.test(line)) inPackages = true;
    else if (inPackages && /^\s+-\s+/.test(line))
      globs.push(
        line
          .replace(/^\s+-\s+/, "")
          .replace(/["']/g, "")
          .trim(),
      );
    else if (inPackages && /^\S/.test(line)) inPackages = false;
  }
  return globs;
}

/** Package folders for globs like `modules/*`, `app` (the only shapes these workspaces use). */
function packageDirs() {
  const dirs = [];
  for (const glob of workspaceGlobs()) {
    if (glob.endsWith("/*")) {
      const parent = join(root, glob.slice(0, -2));
      if (!existsSync(parent)) continue;
      for (const name of readdirSync(parent)) {
        const dir = join(parent, name);
        if (statSync(dir).isDirectory() && existsSync(join(dir, "package.json"))) dirs.push(dir);
      }
    } else if (existsSync(join(root, glob, "package.json"))) dirs.push(join(root, glob));
  }
  return dirs;
}

const packages = packageDirs().map((dir) => {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies });
  return { dir, rel: relative(root, dir) || ".", name: pkg.name ?? relative(root, dir), scripts: pkg.scripts ?? {}, deps };
});
const byName = new Map(packages.map((p) => [p.name, p]));

// ── What changed ───────────────────────────────────────────────────────────────

function changedFiles() {
  if (values.staged) return git("diff", "--cached", "--name-only", "--diff-filter=ACMR").split("\n").filter(Boolean);
  const untracked = git("ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean);
  if (values.since) return [...git("diff", "--name-only", `${git("merge-base", values.since, "HEAD")}`).split("\n"), ...untracked].filter(Boolean);
  const dirty = [...git("diff", "--name-only", "HEAD").split("\n"), ...untracked].filter(Boolean);
  if (dirty.length) return dirty;
  // A clean checkout: what the last commit changed.
  return git("diff", "--name-only", "HEAD~1", "HEAD").split("\n").filter(Boolean);
}

function affectedPackages() {
  if (values.all) return packages;
  // Docs change no build, typecheck or test.
  const files = changedFiles().filter((f) => !/\.(md|txt)$/i.test(f));
  // The deepest package folder holding each file; a root file (lockfile, shared config) touches every package.
  const direct = new Set();
  for (const file of files) {
    const abs = join(root, file);
    const owner = packages.filter((p) => p.rel !== "." && abs.startsWith(`${p.dir}/`)).sort((a, b) => b.dir.length - a.dir.length)[0];
    if (owner) direct.add(owner);
    else if (/^(pnpm-lock\.yaml|package\.json|tsconfig[^/]*\.json|vitest\.shared\.ts)$/.test(file)) for (const p of packages) direct.add(p);
  }
  // Plus everything depending on them, transitively.
  const affected = new Set(direct);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of packages)
      if (!affected.has(p) && p.deps.some((d) => affected.has(byName.get(d)))) {
        affected.add(p);
        grew = true;
      }
  }
  return packages.filter((p) => affected.has(p));
}

// ── Running ────────────────────────────────────────────────────────────────────

const binPath = (dir) => {
  const bins = [];
  for (let d = dir; ; d = dirname(d)) {
    bins.push(join(d, "node_modules", ".bin"));
    if (d === root || dirname(d) === d) break;
  }
  return [...bins, process.env.PATH].join(delimiter);
};

const withoutForceColor = ({ FORCE_COLOR, ...env }) => env;

function run(pkg, script) {
  return new Promise((resolve) => {
    const started = Date.now();
    let output = "";
    const child = spawn("sh", ["-c", pkg.scripts[script]], {
      cwd: pkg.dir,
      // NO_COLOR, not FORCE_COLOR=0: tsc 7 colors its output when FORCE_COLOR is set at all.
      env: { ...withoutForceColor(process.env), PATH: binPath(pkg.dir), NO_COLOR: "1", npm_lifecycle_event: script, npm_package_name: pkg.name },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (c) => (output += c));
    child.stderr.on("data", (c) => (output += c));
    child.on("close", (code) => resolve({ pkg, script, code: code ?? 1, ms: Date.now() - started, output }));
  });
}

async function runAll(script, list) {
  const jobs = Math.max(1, Number(values.jobs) || Math.min(8, Math.ceil(cpus().length / 2)));
  // A build reads the dist/ of the packages it depends on (ui only exports dist/), so builds go in dependency order,
  // as `pnpm -r` does; typechecks and tests read sources and all start at once.
  const ordered = /build|pack/.test(script);
  const inRun = new Set(list);
  const pending = [...list];
  const done = new Set();
  const results = [];
  let running = 0;
  let wake = () => {};
  const ready = (p) => !ordered || p.deps.every((d) => !inRun.has(byName.get(d)) || done.has(byName.get(d)));
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      while (pending.length) {
        // Nothing ready and nothing running is a dependency cycle (a devDependency both ways): take the next one anyway.
        const index = Math.max(0, pending.findIndex(ready));
        if (!ready(pending[index]) && running > 0) {
          await new Promise((resolve) => {
            const previous = wake;
            wake = () => (previous(), resolve());
          });
          continue;
        }
        const [pkg] = pending.splice(index, 1);
        running++;
        results.push(await run(pkg, script));
        running--;
        done.add(pkg);
        const waiting = wake;
        wake = () => {};
        waiting();
      }
    }),
  );
  return results.sort((a, b) => a.pkg.rel.localeCompare(b.pkg.rel));
}

/** The lines of a failure worth reading: errors and what follows them, else the end. */
function excerpt(output) {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
  const telling = /error|fail|✗|×|expected|received|assert|cannot|not found|exception|ERR_/i;
  const picked = [];
  for (let i = 0; i < lines.length && picked.length < 40; i++) {
    if (telling.test(lines[i])) for (const l of lines.slice(i, i + 3)) if (l.trim() && !picked.includes(l)) picked.push(l);
  }
  return (picked.length ? picked : lines.filter((l) => l.trim()).slice(-20)).slice(0, 40);
}

const list = affectedPackages();
let failed = 0;
for (const script of scripts) {
  const withScript = list.filter((p) => p.scripts[script]);
  if (!withScript.length) {
    if (values.quiet) continue;
    process.stdout.write(`${script}: no affected package has it${list.length ? ` (${list.length} affected)` : " (the change touches no package)"}\n`);
    continue;
  }
  const results = await runAll(script, withScript);
  const log = join(existsSync("/tmp") ? "/tmp" : tmpdir(), `affected-${repo}-${script}.log`);
  writeFileSync(log, results.map((r) => `=== ${r.pkg.name} (${r.pkg.rel}) ${script}: exit ${r.code}, ${r.ms} ms\n${r.output}`).join("\n"));
  const bad = results.filter((r) => r.code !== 0);
  failed += bad.length;
  process.stdout.write(
    `${script}: ${results.length - bad.length} of ${results.length} affected package${results.length === 1 ? "" : "s"} passed` +
      `${values.quiet ? "" : ` (${results.map((r) => `${r.code ? "✗" : "✓"} ${r.pkg.name}`).join(", ")})`}; full output: ${log}\n`,
  );
  for (const r of bad)
    process.stdout.write(
      `\n✗ ${r.pkg.name} ${script} (exit ${r.code}):\n${excerpt(r.output)
        .map((l) => `  ${l}`)
        .join("\n")}\n`,
    );
}
process.exit(failed ? 1 : 0);
