import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, useMemo, type ReactNode } from "react";

/** A person as modules show them: an id and a display name, nothing more. */
export interface Person {
  readonly id: number;
  readonly name: string;
}

/**
 * Where names come from. The built-in IAM's `<IamAccess>` provides one
 * (`iam:people`); apps without IAM pass their own to `<PeopleProvider>`.
 */
export interface PeopleSource {
  /** Names for these user ids. Ids the caller may not see are simply missing. */
  names(ids: readonly number[]): Promise<readonly Person[]>;
  /** Everyone the caller may pick (assignees, mentions). Leave out where there's no such list. */
  list?(): Promise<readonly Person[]>;
}

interface PeopleValue {
  readonly me: number | undefined;
  readonly source: PeopleSource | undefined;
  readonly load: ((id: number) => Promise<string | null>) | undefined;
}

const PeopleContext = createContext<PeopleValue>({ me: undefined, source: undefined, load: undefined });

/** Lookups made in the same tick go out as one `names` call. */
function batcher(source: PeopleSource) {
  type Waiter = { resolve: (name: string | null) => void; reject: (error: unknown) => void };
  let waiting: Map<number, Waiter[]> | undefined;
  return (id: number) =>
    new Promise<string | null>((resolve, reject) => {
      if (!waiting) {
        const batch = (waiting = new Map<number, Waiter[]>());
        queueMicrotask(() => {
          waiting = undefined;
          source.names([...batch.keys()]).then(
            (people) => {
              const byId = new Map(people.map((p) => [p.id, p.name]));
              for (const [key, waiters] of batch) for (const w of waiters) w.resolve(byId.get(key) ?? null);
            },
            (error: unknown) => {
              for (const waiters of batch.values()) for (const w of waiters) w.reject(error);
            },
          );
        });
      }
      waiting.set(id, [...(waiting.get(id) ?? []), { resolve, reject }]);
    });
}

/**
 * Who the current user is and how to name people, for modules' web parts
 * (`useMe`, `usePersonName`, `<PersonName>`, `usePeople`). Put it inside
 * `<ModuleHostProvider>` and a TanStack `QueryClientProvider`. Without it
 * modules still work: `useMe()` is undefined and names fall back to ids.
 */
export function PeopleProvider({ me, source, children }: { me?: number; source?: PeopleSource; children: ReactNode }) {
  const value = useMemo(() => ({ me, source, load: source ? batcher(source) : undefined }), [me, source]);
  return <PeopleContext.Provider value={value}>{children}</PeopleContext.Provider>;
}

/** The current user's id, or undefined when the app doesn't say (no `<PeopleProvider me>`). */
export function useMe(): number | undefined {
  return useContext(PeopleContext).me;
}

/** A person's display name: undefined while loading, null when unknown or not visible. */
export function usePersonName(id: number | null | undefined): string | null | undefined {
  const { load } = useContext(PeopleContext);
  const query = useQuery({
    queryKey: ["_people", "name", id],
    queryFn: () => load!(id!),
    enabled: load !== undefined && id !== null && id !== undefined,
    staleTime: 5 * 60_000,
  });
  if (id === null || id === undefined || !load) return null;
  return query.data;
}

/**
 * A person's name, with `fallback` while it loads or when it's unknown
 * (default `#<id>`). `you` replaces the current user's name, e.g. "you".
 */
export function PersonName({ id, fallback, you, className }: { id: number | null; fallback?: ReactNode; you?: ReactNode; className?: string }) {
  const me = useMe();
  const name = usePersonName(id);
  const shown = id !== null && you !== undefined && id === me ? you : (name ?? fallback ?? (id === null ? "" : `#${id}`));
  return <span className={className}>{shown}</span>;
}

/** Everyone the caller may pick, sorted by name; undefined while loading or where the source has no list. */
export function usePeople(): readonly Person[] | undefined {
  const { source } = useContext(PeopleContext);
  const query = useQuery({
    queryKey: ["_people", "list"],
    queryFn: async () => [...(await source!.list!())].sort((a, b) => a.name.localeCompare(b.name)),
    enabled: source?.list !== undefined,
    staleTime: 5 * 60_000,
  });
  return query.data;
}
