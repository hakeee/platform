/**
 * Checks as traces: what the vitest reporter (`./vitest`) and `otel-tsc` (a typecheck) send, so "was it already
 * broken before my change?" is one query instead of a stash and a second run.
 *
 * Both send under one host per repo, `<repo>-checks` (`service.namespace`), as `service.name` vitest or tsc, with
 * the checkout on the resource (`vcs.repository.name`, `vcs.ref.head.name`, `vcs.ref.head.revision`) and on each
 * run span `check.kind` (test, typecheck), `check.package` and `vcs.uncommitted_files` (how many files differ from
 * that revision: a failure on a clean commit is a baseline, one on uncommitted work may be yours).
 *
 *   otel-tsc -p tsconfig.json --noEmit     tsc with the same arguments, its output unchanged, and the run as a
 *                                          trace: a `tsc <package>` span and a span per error (file, line, code,
 *                                          message; the first 100). Exits with tsc's code. It also fails when the
 *                                          package reaches two copies of a library that must be one (drizzle-orm,
 *                                          zod, react, fastify, module-host: `duplicateCopies`), which otherwise shows
 *                                          as hundreds of baffling type errors; OTEL_TSC_DUPLICATES=warn only warns.
 *
 * Sent as OTLP/JSON to OTEL_EXPORTER_OTLP_TRACES_ENDPOINT or `<OTEL_EXPORTER_OTLP_ENDPOINT>/v1/traces` (headers
 * from OTEL_EXPORTER_OTLP_HEADERS) within 3 s; nothing when no endpoint is set, and a Collector that's down never
 * fails the check. This file has no relative imports, so `bin/otel-tsc.mjs` runs it from source (Node strips the types).
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

export type Env = Record<string, string | undefined>;
type Value = { stringValue: string } | { intValue: string } | { boolValue: boolean } | { doubleValue: number };
export type Attribute = { key: string; value: Value };
export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: 1;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: Attribute[];
  status: { code: 0 | 1 | 2; message?: string };
  events?: { timeUnixNano: string; name: string; attributes: Attribute[] }[];
}

export const hex = (bytes: number) => randomBytes(bytes).toString("hex");
export const nanos = (ms: number) => `${BigInt(Math.round(ms * 1000)) * 1000n}`;
export const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function attributes(values: Record<string, string | number | boolean | undefined>): Attribute[] {
  const out: Attribute[] = [];
  for (const [key, v] of Object.entries(values)) {
    if (v === undefined || v === "") continue;
    if (typeof v === "boolean") out.push({ key, value: { boolValue: v } });
    else if (typeof v === "number") out.push({ key, value: Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } });
    else out.push({ key, value: { stringValue: cut(v, 4096) } });
  }
  return out;
}

/** OTEL_EXPORTER_OTLP_HEADERS: `a=1,b=x%2Cy`. */
function headersOf(text: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const pair of (text ?? "").split(",")) {
    const at = pair.indexOf("=");
    if (at > 0) headers[pair.slice(0, at).trim()] = decodeURIComponent(pair.slice(at + 1).trim());
  }
  return headers;
}

/** Where traces go, or undefined when telemetry is off. */
export function tracesEndpoint(env: Env): string | undefined {
  if (env.OTEL_SDK_DISABLED === "true" || env.OTEL_TRACES_EXPORTER === "none") return undefined;
  if (env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) return env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
  if (env.OTEL_EXPORTER_OTLP_ENDPOINT) return `${env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/, "")}/v1/traces`;
  return undefined;
}

const git = (cwd: string, ...args: string[]) => {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim();
  } catch {
    return "";
  }
};

export interface Checkout {
  repo: string;
  branch: string;
  revision: string;
  uncommitted: number;
}

/** The repo, branch, revision and uncommitted files of a folder; empty strings outside git. */
export function checkoutOf(cwd: string): Checkout {
  const common = git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const repo = common ? (basename(common) === ".git" ? basename(dirname(common)) : basename(common, ".git")) : basename(cwd);
  const status = common ? git(cwd, "status", "--porcelain") : "";
  return {
    repo,
    branch: common ? git(cwd, "branch", "--show-current") : "",
    revision: common ? git(cwd, "rev-parse", "--short=12", "HEAD") : "",
    uncommitted: status ? status.split("\n").length : 0,
  };
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** The host checks of a repo report under. */
export const checksHost = (repo: string) => `${slug(repo) || "repo"}-checks`;

export function packageName(cwd: string): string {
  try {
    return (JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as { name?: string }).name ?? basename(cwd);
  } catch {
    return basename(cwd);
  }
}

/** One check run as an OTLP/JSON request body. */
export function checkTrace(service: "vitest" | "tsc", checkout: Checkout, spans: OtlpSpan[]) {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: attributes({
            "service.name": service,
            "service.namespace": checksHost(checkout.repo),
            "deployment.environment.name": "test",
            "vcs.repository.name": checkout.repo,
            "vcs.ref.head.name": checkout.branch,
            "vcs.ref.head.revision": checkout.revision,
            "process.runtime.name": "nodejs",
            "process.runtime.version": process.versions.node,
          }),
        },
        scopeSpans: [{ scope: { name: `@hakeee/otel/${service}` }, spans }],
      },
    ],
  };
}

/** Posts a trace; complains on stderr instead of failing. */
export async function sendTrace(body: unknown, who: string, env: Env = process.env, doFetch: typeof fetch = fetch): Promise<boolean> {
  const endpoint = tracesEndpoint(env);
  if (!endpoint) return false;
  try {
    const response = await doFetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...headersOf(env.OTEL_EXPORTER_OTLP_HEADERS), ...headersOf(env.OTEL_EXPORTER_OTLP_TRACES_HEADERS) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
    if (response.ok) return true;
    process.stderr.write(`${who}: ${endpoint} answered ${response.status}; this run isn't in the viewer\n`);
  } catch (error) {
    process.stderr.write(`${who}: couldn't send this run to ${endpoint} (${error instanceof Error ? error.message : String(error)})\n`);
  }
  return false;
}

// ── Typecheck ────────────────────────────────────────────────────────────────

export interface Diagnostic {
  file: string;
  line: number;
  column: number;
  code: string;
  message: string;
}

const ansi = /\x1b\[[0-9;]*m/g;

/** tsc's errors from its output, plain (`a.ts(3,5): error TS2322: …`) or pretty (`a.ts:3:5 - error TS2322: …`). */
export function parseDiagnostics(output: string): Diagnostic[] {
  const found: Diagnostic[] = [];
  let last: Diagnostic | undefined;
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(ansi, "");
    const match = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line) ?? /^(.+?):(\d+):(\d+) - error (TS\d+): (.*)$/.exec(line);
    if (match) {
      last = { file: match[1]!.trim(), line: Number(match[2]), column: Number(match[3]), code: match[4]!, message: match[5]!.trim() };
      found.push(last);
    } else if (last && /^ {2}\S/.test(line) && !/^ {2}\d+ /.test(line)) {
      // A plain diagnostic's further lines (the chain of reasons); not pretty output's source excerpt.
      last.message = `${last.message} ${line.trim()}`;
    } else if (!line.startsWith(" ")) last = undefined;
  }
  return found;
}

// ── One copy ─────────────────────────────────────────────────────────────────

/** Libraries an app and the platform packages it links must share: two copies break types (and React at runtime). */
export const ONE_COPY = [
  "drizzle-orm",
  "better-sqlite3",
  "zod",
  "react",
  "react-dom",
  "fastify",
  "@tanstack/react-query",
  "@hakeee/module-host",
  "@hakeee/i18n",
];

interface Manifest {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const manifest = (dir: string): Manifest | undefined => {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
  } catch {
    return undefined;
  }
};

/** Where `name` resolves from `dir` the way Node does (node_modules of the folder and each one above), as a real path. */
function resolvePackage(dir: string, name: string): string | undefined {
  for (let d = dir; ; d = dirname(d)) {
    const candidate = join(d, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(d) === d) return undefined;
  }
}

export interface Duplicate {
  name: string;
  /** Each copy's folder and the packages that reach it. */
  copies: { dir: string; from: string[] }[];
}

/**
 * The libraries of `ONE_COPY` that a package reaches as more than one copy: its own, and those of the @hakeee/*
 * packages it links from source (a link, a workspace: their own node_modules resolve their peers). Packages
 * installed from a registry or tarball are left alone: pnpm resolves their peers with the app's.
 */
export function duplicateCopies(dir: string, names: readonly string[] = ONE_COPY): Duplicate[] {
  const copies = new Map<string, Map<string, Set<string>>>();
  const visited = new Set<string>();
  const visit = (at: string, own: boolean, depth: number) => {
    const real = realpathSync(at);
    if (visited.has(real) || depth > 4) return;
    visited.add(real);
    const pkg = manifest(real);
    if (!pkg) return;
    const declared = { ...pkg.dependencies, ...pkg.peerDependencies, ...(own ? pkg.devDependencies : {}) };
    for (const name of names) {
      if (!(name in declared)) continue;
      const found = resolvePackage(real, name);
      if (!found) continue;
      const byCopy = copies.get(name) ?? new Map<string, Set<string>>();
      copies.set(name, byCopy);
      const from = byCopy.get(found) ?? new Set<string>();
      byCopy.set(found, from);
      from.add(pkg.name ?? basename(real));
    }
    for (const dep of Object.keys(declared)) {
      if (!dep.startsWith("@hakeee/")) continue;
      const found = resolvePackage(real, dep);
      // Linked from source (not a store copy under node_modules/.pnpm): its peers resolve from its own tree.
      if (found && !found.includes("/node_modules/.pnpm/")) visit(found, false, depth + 1);
    }
  };
  visit(dir, true, 0);
  const found: Duplicate[] = [];
  for (const [name, byCopy] of copies)
    if (byCopy.size > 1) found.push({ name, copies: [...byCopy].map(([copyDir, from]) => ({ dir: copyDir, from: [...from].sort() })) });
  return found;
}

export function duplicatesText(duplicates: Duplicate[], cwd: string): string {
  const lines = duplicates.flatMap((d) => [
    `otel-tsc: ${d.copies.length} copies of ${d.name} are reached from here:`,
    ...d.copies.map((c) => `  ${relative(cwd, c.dir) || "."}  (${c.from.join(", ")})`),
  ]);
  return [
    ...lines,
    "  Their types don't mix (expect many errors naming the same type twice) and at runtime they are separate libraries.",
    "  Make the app use the platform's copy: a pnpm override (Ebba's pnpm-workspace.yaml) or web's .pnpmfile.cjs link mode.",
    "",
  ].join("\n");
}

export interface TypecheckRun {
  pkg: string;
  args: string[];
  checkout: Checkout;
  diagnostics: Diagnostic[];
  exitCode: number;
  startMs: number;
  endMs: number;
  /** The output's last lines, for a failure tsc didn't word as diagnostics (a bad flag, a missing tsconfig). */
  tail?: string;
  duplicates?: Duplicate[];
}

const MAX_ERROR_SPANS = 100;

export function typecheckTrace(run: TypecheckRun) {
  const traceId = hex(16);
  const runId = hex(8);
  const files = new Set(run.diagnostics.map((d) => d.file));
  const failed = run.exitCode !== 0 || run.diagnostics.length > 0;
  const twice = (run.duplicates ?? []).map((d) => d.name);
  const spans: OtlpSpan[] = [
    {
      traceId,
      spanId: runId,
      name: `tsc ${run.pkg}`,
      kind: 1,
      startTimeUnixNano: nanos(run.startMs),
      endTimeUnixNano: nanos(run.endMs),
      attributes: attributes({
        "check.kind": "typecheck",
        "check.package": run.pkg,
        "check.status": failed ? "failure" : "success",
        "tsc.args": run.args.join(" "),
        "tsc.errors": run.diagnostics.length,
        "tsc.files_with_errors": files.size,
        "process.exit.code": run.exitCode,
        "check.duplicates": twice.join(","),
        "vcs.uncommitted_files": run.checkout.uncommitted,
      }),
      status: !failed
        ? { code: 0 }
        : {
            code: 2,
            message: [
              twice.length ? `two copies of ${twice.join(", ")}` : "",
              run.diagnostics.length
                ? `${plural(run.diagnostics.length, "type error")} in ${plural(files.size, "file")}`
                : twice.length && run.exitCode === 1
                  ? ""
                  : cut(`tsc exited with ${run.exitCode}${run.tail ? `: ${run.tail}` : ""}`, 500),
            ]
              .filter(Boolean)
              .join("; "),
          },
    },
  ];
  for (const d of run.diagnostics.slice(0, MAX_ERROR_SPANS))
    spans.push({
      traceId,
      spanId: hex(8),
      parentSpanId: runId,
      name: `${d.code} ${d.file}`,
      kind: 1,
      startTimeUnixNano: nanos(run.endMs),
      endTimeUnixNano: nanos(run.endMs),
      attributes: attributes({ "code.file.path": d.file, "code.line.number": d.line, "code.column.number": d.column, "tsc.code": d.code }),
      status: { code: 2, message: cut(d.message, 500) },
    });
  return checkTrace("tsc", run.checkout, spans);
}

/**
 * `otel-tsc <tsc arguments>`: runs tsc (from PATH: a package script's node_modules/.bin) with them, passes its
 * output through, sends the run and returns tsc's exit code. Pretty output when the terminal is one.
 */
export async function typecheck(args: string[], options: { env?: Env; cwd?: string; fetch?: typeof fetch } = {}): Promise<number> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const tscArgs = process.stdout.isTTY && !args.some((a) => a.startsWith("--pretty")) ? [...args, "--pretty"] : args;
  const startMs = Date.now();
  let duplicates: Duplicate[] = [];
  try {
    duplicates = duplicateCopies(cwd);
  } catch (error) {
    process.stderr.write(`otel-tsc: couldn't look for duplicate libraries (${error instanceof Error ? error.message : String(error)})\n`);
  }
  let output = "";
  const exitCode = await new Promise<number>((resolve) => {
    const child = spawn("tsc", tscArgs, { cwd, env: env as NodeJS.ProcessEnv, stdio: ["inherit", "pipe", "pipe"] });
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      process.stderr.write(chunk);
    });
    child.on("error", (error) => {
      process.stderr.write(`otel-tsc: couldn't run tsc (${error.message})\n`);
      resolve(127);
    });
    child.on("close", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });
  // After tsc's output, so it's the last thing read.
  if (duplicates.length) process.stderr.write(duplicatesText(duplicates, cwd));
  const code = duplicates.length && env.OTEL_TSC_DUPLICATES !== "warn" ? exitCode || 1 : exitCode;
  if (!tracesEndpoint(env)) return code;
  const diagnostics = parseDiagnostics(output);
  const tail = output.replace(ansi, "").trim().split("\n").slice(-3).join(" ").trim();
  await sendTrace(
    typecheckTrace({ pkg: packageName(cwd), args, checkout: checkoutOf(cwd), diagnostics, exitCode: code, startMs, endMs: Date.now(), tail, duplicates }),
    "otel-tsc",
    env,
    options.fetch,
  );
  return code;
}
