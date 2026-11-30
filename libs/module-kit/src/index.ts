/**
 * Small helpers every shared module uses, so they behave the same way:
 *
 * - **Org scoping.** Shared modules store an `org_id` on every row from the
 *   start. module-host passes handlers only `userId` and `sessionId` today, so
 *   apps with orgs pass `orgOf` (e.g. the session's active org, kept by the
 *   app when someone switches orgs); apps without orgs use org 0. Once the
 *   host carries `call.orgId`, the default picks it up and `orgOf` can go.
 * - **Time.** Timestamps are ISO strings in contracts and milliseconds in the
 *   database; `now` is injectable for tests.
 * - **JSON columns** parsed defensively, so a hand-edited row can't crash a list.
 */

/** The parts of module-host's caller these helpers read. */
export interface CallerLike {
  readonly userId: number;
  readonly sessionId: string;
  readonly orgId?: number;
}

export type OrgOf = (call: CallerLike) => number;

/** `call.orgId` when the host provides one, else 0 (apps without orgs). */
export const defaultOrgOf: OrgOf = (call) => call.orgId ?? 0;

export interface ModuleOptions {
  /** Which org a call acts in. Default: `call.orgId`, else 0. */
  orgOf?: OrgOf;
  /** The clock, for tests. */
  now?: () => number;
}

export function resolveOptions(options: ModuleOptions = {}) {
  return { orgOf: options.orgOf ?? defaultOrgOf, now: options.now ?? Date.now };
}

export const iso = (ms: number) => new Date(ms).toISOString();
export const isoOrNull = (ms: number | null | undefined) => (ms === null || ms === undefined ? null : iso(ms));

/** Parses a JSON column, falling back when it's missing or broken. */
export function json<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** `type:id` references between modules (`client:4`, `task:12`), which stay plain text: no cross-module foreign keys. */
export interface Ref {
  type: string;
  id: string;
}
export const refOf = (type: string, id: string | number) => `${type}:${id}`;
export function parseRef(ref: string): Ref | null {
  const i = ref.indexOf(":");
  if (i <= 0 || i === ref.length - 1) return null;
  return { type: ref.slice(0, i), id: ref.slice(i + 1) };
}

/** Access to records another module owns, registered by the app: may this caller see (or change) `ref`? */
export type RefAccess = (call: CallerLike, ref: Ref, mode: "read" | "write") => boolean | Promise<boolean>;
