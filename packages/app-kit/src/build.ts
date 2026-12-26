/**
 * The server for production, in `dist-server/`, which runs anywhere Node does without the checkouts:
 *
 *   main.js, cli.js      the server and its commands; register.js: telemetry, `node --import ./register.js main.js`
 *   migrations/<module>  every module's migrations
 *   node_modules/        the npm packages our code imports, with theirs, as pnpm installed them
 *
 * Our own code (the app's and the platform's TypeScript) is bundled. npm packages stay as they are: some are native, and
 * telemetry hooks into others as Node loads them. `vite.server.config.ts`:
 *
 * ```ts
 * export default serverBuild({ dir: import.meta.dirname, scopes: ["shop"] });
 * ```
 */
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { Plugin, UserConfig } from "vite";

/** Prebuilt binaries for other systems. */
const FOREIGN = /\/prebuilds\/(?!linux-(x64|arm64)(\.node)?(\/|$))[^/]+/;

const nameOf = (specifier: string) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

/** Where an importer's `name` is installed: the nearest node_modules that has it, as Node looks. */
function packageDir(name: string, from: string): string | undefined {
  for (let dir = realpathSync(from); ; dir = dirname(dir)) {
    const found = join(dir, "node_modules", name);
    if (existsSync(join(found, "package.json"))) return realpathSync(found);
    if (dir === dirname(dir)) return undefined;
  }
}

interface Manifest {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

/** Copies packages with all they need, each once, linked together the way pnpm does. */
function copyPackages(direct: ReadonlyMap<string, string>, target: string) {
  const store = join(target, ".store");
  const copied = new Map<string, string>(); // real dir → its copy
  const link = (name: string, to: string, modules: string) => {
    const at = join(modules, name);
    if (existsSync(at)) return;
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(relative(dirname(at), to), at);
  };
  const copy = (dir: string): string => {
    const known = copied.get(dir);
    if (known) return known;
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
    let home = join(store, `${manifest.name.replace("/", "+")}@${manifest.version}`);
    // The same version with other peers is another copy.
    for (let n = 2; existsSync(home); n++) home = join(store, `${manifest.name.replace("/", "+")}@${manifest.version}_${n}`);
    const modules = join(home, "node_modules");
    const to = join(modules, manifest.name);
    copied.set(dir, to);
    cpSync(dir, to, { recursive: true, filter: (from) => basename(from) !== "node_modules" && !FOREIGN.test(from) });
    // Optional peers are left out: the ones we use (drizzle's better-sqlite3) we import ourselves, so Node finds them on top.
    const peers = Object.keys(manifest.peerDependencies ?? {}).filter((name) => !manifest.peerDependenciesMeta?.[name]?.optional);
    for (const name of [...peers, ...Object.keys({ ...manifest.optionalDependencies, ...manifest.dependencies })]) {
      const found = packageDir(name, dir);
      if (found) link(name, copy(found), modules);
      // Other platforms' binaries and peers nobody installed are fine to miss; a dependency isn't.
      else if (manifest.dependencies?.[name] && !manifest.optionalDependencies?.[name])
        throw new Error(`${manifest.name} needs ${name}, which isn't installed`);
    }
    return to;
  };
  for (const [name, dir] of direct) link(name, copy(dir), target);
}

function selfContained(out: string, ours: RegExp): Plugin {
  const packages = new Map<string, string>();
  const migrations = new Map<string, string>();
  const use = (name: string, importer: string) => {
    const dir = packageDir(name, dirname(importer));
    if (!dir) throw new Error(`${importer} imports ${name}, which isn't installed`);
    const before = packages.get(name);
    if (before && before !== dir) throw new Error(`two copies of ${name}: ${before} and ${dir} (pnpm-workspace.yaml, overrides)`);
    packages.set(name, dir);
  };
  return {
    name: "self-contained-server",
    enforce: "pre",
    resolveId(specifier, importer) {
      if (!importer || /^[./\0]/.test(specifier) || ours.test(specifier)) return null;
      if (isBuiltin(specifier)) return { id: specifier, external: true };
      use(nameOf(specifier), importer);
      return { id: specifier, external: true };
    },
    transform(code, id) {
      const file = id.split("?")[0]!;
      if (file.endsWith("/libs/otel/src/register.ts")) use("@opentelemetry/instrumentation", file); // its loader hook, by name
      const changed = code.replace(/new URL\("((?:\.\.\/)+migrations[^"]*)", import\.meta\.url\)/g, (_, path: string) => {
        const from = resolve(dirname(file), path);
        const root = from.slice(0, from.indexOf("/migrations"));
        const name = `${basename(root)}${from.slice(from.indexOf("/migrations") + "/migrations".length)}`;
        const other = migrations.get(name);
        if (other && other !== from) throw new Error(`two modules called ${name}: ${other} and ${from}`);
        migrations.set(name, from);
        return `new URL("./migrations/${name}", import.meta.url)`;
      });
      return changed === code ? null : { code: changed, map: null };
    },
    closeBundle() {
      for (const [name, from] of migrations) cpSync(from, join(out, "migrations", name), { recursive: true });
      copyPackages(packages, join(out, "node_modules"));
      this.info(`${migrations.size} modules' migrations, ${packages.size} npm packages`);
    },
    buildStart: () => rmSync(out, { recursive: true, force: true }),
  };
}

export interface ServerBuildOptions {
  /** The app's folder: `server/main.ts` and `server/cli.ts` are in it, `dist-server` goes there. */
  dir: string;
  /** npm scopes of the app's own packages (`shop` for `@shop/module-orders`), bundled like the platform's. */
  scopes?: readonly string[];
}

export function serverBuild({ dir, scopes = [] }: ServerBuildOptions): UserConfig {
  const out = resolve(dir, "dist-server");
  return {
    root: dir,
    plugins: [selfContained(out, new RegExp(`^@(${["hakeee", ...scopes].join("|")})/`))],
    publicDir: false,
    resolve: { conditions: ["development"], tsconfigPaths: false },
    ssr: { noExternal: true, resolve: { conditions: ["development"], externalConditions: [] } },
    build: {
      ssr: true,
      outDir: out,
      emptyOutDir: true,
      target: "node24",
      minify: false,
      sourcemap: true,
      rollupOptions: {
        input: {
          main: resolve(dir, "server/main.ts"),
          cli: resolve(dir, "server/cli.ts"),
          register: resolve(import.meta.dirname, "../../../libs/otel/src/register.ts"),
        },
        // One folder: the migrations are found from any chunk.
        output: { format: "es", entryFileNames: "[name].js", chunkFileNames: "chunk-[name]-[hash].js" },
      },
    },
  };
}
