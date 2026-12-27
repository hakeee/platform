#!/usr/bin/env node
/**
 * Which packages changed since their release but still carry its version: what to bump and tag before an app installing
 * release tarballs can have it. In dependency order, since a package's `workspace:*` dependencies become exact versions
 * when it's packed (release those first). Tests don't count as a change; uncommitted work does.
 *
 *   node scripts/unreleased.mjs            the list (always exits 0: CI runs it as a reminder)
 *   node scripts/unreleased.mjs --strict   exits 1 when anything is listed
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const tags = new Set(git("tag", "--list", "*-v*").split("\n").filter(Boolean));
if (!tags.size) console.warn("No release tags here (a shallow clone? fetch them with `git fetch --tags`).");

const packages = ["packages", "libs", "modules"].flatMap((group) =>
  readdirSync(join(root, group))
    .map((name) => join(group, name))
    .filter((dir) => existsSync(join(root, dir, "package.json")))
    .map((dir) => ({ dir, ...JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) }))
    .filter((p) => !p.private && p.name?.startsWith("@hakeee/")),
);

/** vault-service-v<x> releases both vault-service packages. */
const tagOf = (p) => `${p.name === "@hakeee/vault-service-react" ? "vault-service" : p.name.slice("@hakeee/".length)}-v${p.version}`;
const isTest = (file) => /\.test\.[cm]?[jt]sx?$/.test(file) || /(^|\/)(test|__tests__)\//.test(file);

const found = [];
for (const p of packages) {
  const tag = tagOf(p);
  if (!tags.has(tag)) {
    found.push({ ...p, why: `${p.version} has no tag ${tag} yet` });
    continue;
  }
  const changed = git("diff", "--name-only", tag, "--", p.dir)
    .split("\n")
    .filter((f) => f && !isTest(f));
  const untracked = git("ls-files", "--others", "--exclude-standard", "--", p.dir)
    .split("\n")
    .filter((f) => f && !isTest(f));
  const files = changed.length + untracked.length;
  if (!files) continue;
  const commits = Number(git("rev-list", "--count", `${tag}..HEAD`, "--", p.dir));
  found.push({ ...p, why: `${files} file${files === 1 ? "" : "s"} changed since ${tag}${commits ? ` (${commits} commit${commits === 1 ? "" : "s"})` : ""}` });
}

// Dependencies first.
const byName = new Map(found.map((p) => [p.name, p]));
const ordered = [];
const visit = (p, seen = new Set()) => {
  if (ordered.includes(p) || seen.has(p)) return;
  seen.add(p);
  for (const dep of Object.keys({ ...p.dependencies, ...p.peerDependencies })) if (byName.has(dep)) visit(byName.get(dep), seen);
  ordered.push(p);
};
for (const p of found) visit(p);

if (!ordered.length) console.log("Every package is as released.");
else {
  console.log(`${ordered.length} of ${packages.length} packages changed since their release (bump, commit, tag ${"<name>-v<version>"}; in this order):`);
  const width = Math.max(...ordered.map((p) => p.name.length));
  for (const p of ordered) console.log(`  ${p.name.padEnd(width)}  ${p.version.padEnd(7)}  ${p.why}`);
  // One notice: GitHub shows only the first 10 of a step's notices on the run's page.
  if (process.env.GITHUB_ACTIONS)
    console.log(`::notice title=${ordered.length} packages unreleased (in release order; the step's log says why)::${ordered.map((p) => p.name).join(", ")}`);
}
if (process.argv.includes("--strict") && ordered.length) process.exit(1);
