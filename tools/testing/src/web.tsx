/**
 * Renders modules' web parts against their real server modules, in-process:
 *
 * ```tsx
 * import { click, mountWeb, until } from "@hakeee/testing/web"; // first import: installs the DOM
 * const t = createTestHost([createNotesServer({ ... })]);
 * const web = mountWeb(t, { serve: [notesContract], modules: [clientsWeb, notesWeb], path: "/clients/4", language: "cs" });
 * web.actAs(2);
 * ```
 *
 * The browser's requests go to `host.client(contract)` as the current caller,
 * so access rules, org scoping and errors are the server's own.
 */
import "./dom.js";
import Fastify, { type FastifyInstance } from "fastify";
import { LanguageProvider } from "@hakeee/i18n/react";
import type { AnyContract } from "@hakeee/module-host";
import {
  AccessProvider,
  ModuleHostProvider,
  PeopleProvider,
  RouterOutlet,
  createWebHost,
  memoryHistory,
  type AnyWebModule,
  type PeopleSource,
} from "@hakeee/module-host/web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { createTestHost } from "./index.js";

export * from "./dom.js";

type TestHost = ReturnType<typeof createTestHost>;

export interface MountOptions {
  /** Contracts whose operations the browser may call. */
  serve: readonly AnyContract[];
  /** The app's web modules (requirements are pulled in). */
  modules: readonly AnyWebModule[];
  path?: string;
  language?: string;
  /** The language's fallbacks (`<LanguageProvider fallbacks>`), usually the app's other languages. */
  fallbacks?: readonly string[];
  /** Vault state as the app would tell `<ModuleHostProvider unlocked>`. Default true. */
  unlocked?: boolean;
  /**
   * Who the user is and their colleagues' names (`<PeopleProvider>`), from the
   * test host's `user` table ("User 1", …). Default true; false tests a module
   * in an app that doesn't provide people.
   */
  people?: boolean;
  /** The org the caller acts in. Default 1. */
  orgId?: number;
  /** Where the app mounts public routes (`createWebHost({ publicUrl })`). Default `/p`. */
  publicUrl?: string;
  /** Who's logged in at first. Default user 1. */
  userId?: number;
  /**
   * What the user may do, for `useCan` (`<AccessProvider>`); pass the same rule
   * as the test host's `authorize`. Without it everything is allowed, as in an
   * app without IAM.
   */
  access?: (caller: { userId: number; orgId?: number }, action: string) => boolean;
}

let mounted: { root: Root; container: HTMLElement } | undefined;

/** Unmounts what `mountWeb` rendered. Call it in `afterEach`. */
export function unmountWeb(): void {
  if (!mounted) return;
  const { root, container } = mounted;
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  mounted = undefined;
}

export function mountWeb(test: TestHost, options: MountOptions) {
  const orgId = options.orgId ?? 1;
  let caller = test.as(options.userId ?? 1, orgId);
  const clients = new Map(
    options.serve.map((contract) => [
      contract.id,
      test.host.client(contract as never) as { queries: Record<string, unknown>; commands: Record<string, unknown> },
    ]),
  );

  // Module routes (`ctx.routes`, e.g. a streamed answer) go to the real routes, as the current caller.
  let routes: Promise<FastifyInstance> | undefined;
  const route = async (url: string, init: RequestInit) => {
    // The page counts as unlocked (the default), so the caller's vault is too.
    if (options.unlocked ?? true) test.unlock(caller.userId);
    routes ??= (async () => {
      const app = Fastify();
      await app.register(test.host.routes, { prefix: "/m" });
      return app;
    })();
    const res = await (
      await routes
    ).inject({
      method: (init.method ?? "GET") as "GET",
      url,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        "x-test-user": String(caller.userId),
        ...(caller.orgId === undefined ? {} : { "x-test-org": String(caller.orgId) }),
      },
      ...(init.body === undefined || init.body === null
        ? {}
        : { payload: init.body instanceof Blob ? Buffer.from(await init.body.arrayBuffer()) : String(init.body) }),
    });
    return new Response(new Uint8Array(res.rawPayload), { status: res.statusCode, headers: res.headers as Record<string, string> });
  };

  const fetch = (async (url: string, init: RequestInit = {}) => {
    if (!/\/rpc\//.test(url)) return route(url, init);
    const [, contractId, op] = /\/([^/]+)\/rpc\/([^/?]+)/.exec(url) ?? [];
    const client = clients.get(contractId ?? "");
    const fn = client && (client.queries[op!] ?? client.commands[op!]);
    if (!fn) return new Response(JSON.stringify({ error: `not served in this test: ${contractId}.${op}` }), { status: 404 });
    try {
      return new Response(JSON.stringify(await (fn as (c: unknown, i: unknown) => Promise<unknown>)(caller, JSON.parse(String(init.body)))), { status: 200 });
    } catch (error) {
      return new Response(JSON.stringify({ error: (error as Error).message }), { status: (error as { status?: number }).status ?? 500 });
    }
  }) as typeof globalThis.fetch;

  const users = () => test.sqlite.prepare("SELECT id, display_name AS name FROM user ORDER BY id").all() as { id: number; name: string }[];
  const people: PeopleSource = {
    names: async (ids) => users().filter((u) => ids.includes(u.id)),
    list: async () => users(),
  };

  const history = memoryHistory(options.path ?? "/");
  const render = (overrides: Partial<Pick<MountOptions, "unlocked" | "language">> = {}) => {
    unmountWeb();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mounted = { root, container };
    const host = createWebHost({ modules: options.modules, baseUrl: "/m", history, fetch, publicUrl: options.publicUrl ?? "/p" });
    const access = options.access;
    const current = caller;
    const withAccess = (node: ReactNode) => (access ? <AccessProvider can={(action) => access(current, action)}>{node}</AccessProvider> : node);
    const app = withAccess(
      <ModuleHostProvider host={host} unlocked={overrides.unlocked ?? options.unlocked ?? true}>
        {options.people === false ? (
          <RouterOutlet />
        ) : (
          <PeopleProvider me={caller.userId} source={people}>
            <RouterOutlet />
          </PeopleProvider>
        )}
      </ModuleHostProvider>,
    );
    act(() =>
      root.render(
        <LanguageProvider language={overrides.language ?? options.language ?? "en"} fallbacks={options.fallbacks}>
          <QueryClientProvider client={(queries = new QueryClient({ defaultOptions: { queries: { retry: false } } }))}>{app}</QueryClientProvider>
        </LanguageProvider>,
      ),
    );
    return container;
  };
  let queries: QueryClient | undefined;
  let container = render();

  return {
    get container() {
      return container;
    },
    history,
    /** Later requests (and, after `remount`, the current user) are this user's. */
    actAs(userId: number, org = orgId) {
      caller = test.as(userId, org);
    },
    /** Renders afresh (empty cache), e.g. after `actAs` or to change vault state or language. */
    remount(overrides: Partial<Pick<MountOptions, "unlocked" | "language">> = {}) {
      container = render(overrides);
    },
    /** Fetches every query again, as live events do when someone else changes something (tests have no socket). */
    async refresh() {
      await act(async () => void (await queries?.invalidateQueries()));
    },
    /** Navigates client-side, as a link click would. */
    open(path: string) {
      act(() => history.push(path));
    },
  };
}
