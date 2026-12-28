import { createLegacyScope, createVaultScope, deriveScopeKeys, type LegacyVaultScope, type ScopeKeys, type VaultScope } from "./crypto/scope.js";
import { hashSessionId } from "./sessions.js";

/**
 * What an app gets for an unlocked session: who it is, and per-feature
 * scopes to encrypt with. Never the DEK - only this package's own routes
 * (wrapping the DEK for a new passkey or recovery key, the worker routes)
 * reach that, through `sessionCacheInternals`, which isn't exported from
 * the package.
 */
export interface VaultHandle {
  readonly userId: number;
  /** A named scope; see `VaultScope`. Keys are derived once per session and cached. */
  scope<Context extends string = string>(name: string): VaultScope<Context>;
  /** Pre-scope data only (see `LegacyVaultScope`). */
  readonly legacy: LegacyVaultScope;
}

/** @internal */
export interface CachedVaultSession {
  userId: number;
  dek: Buffer;
  expiresAt: number;
  scopeKeys: Map<string, ScopeKeys>;
  legacy?: LegacyVaultScope;
  /** Set on lock/drop: outstanding handles refuse, and the key buffers are zeroized. */
  revoked: boolean;
  /** When this session unlocked (step-up freshness for credential changes). */
  unlockedAt: number;
  /** When the cache entry was created (the absolute lifetime runs from here). */
  createdAt: number;
}

/** @internal - raw session access for this package's own routes. */
export interface SessionCacheInternals {
  cacheSession(sessionId: string, userId: number, dek: Buffer): void;
  getSession(sessionId: string): CachedVaultSession | undefined;
  /** Like getSession but does not extend the idle timeout (status polls, liveness checks). */
  peekSession(sessionId: string): CachedVaultSession | undefined;
}

const SWEEP_INTERVAL_MS = 60_000;

/** A session's vault became unlocked, or stopped being (lock, logout, idle timeout). */
export interface VaultChange {
  readonly sessionId: string;
  readonly userId: number;
  readonly unlocked: boolean;
}

const internalsByCache = new WeakMap<object, SessionCacheInternals>();

/** @internal - deliberately not re-exported from the package index. */
export function sessionCacheInternals(cache: SessionCache): SessionCacheInternals {
  const internals = internalsByCache.get(cache);
  if (!internals) throw new Error("not a session cache created by createSessionCache");
  return internals;
}

/** @internal - a named scope's keys for a cached session, derived once and kept with it. */
export function scopeKeysOf(session: CachedVaultSession, name: string): ScopeKeys {
  if (session.revoked) throw new Error("vault session has been locked");
  let keys = session.scopeKeys.get(name);
  if (!keys) {
    keys = deriveScopeKeys(session.dek, name);
    session.scopeKeys.set(name, keys);
  }
  return keys;
}

function toHandle(session: CachedVaultSession): VaultHandle {
  return {
    userId: session.userId,
    scope<Context extends string = string>(name: string) {
      return createVaultScope<Context>(name, scopeKeysOf(session, name), () => session.revoked);
    },
    get legacy() {
      if (session.revoked) throw new Error("vault session has been locked");
      session.legacy ??= createLegacyScope(session.dek, undefined, () => session.revoked);
      return session.legacy;
    },
  };
}

export function createSessionCache(idleTimeoutMs: number, absoluteTimeoutMs: number = 7 * 24 * 60 * 60_000) {
  /**
   * One entry per unlocked session - never serialized, logged, or sent to
   * the browser; dropped on idle timeout or process restart. Call this
   * once per running app and share the returned object everywhere a
   * session needs to be read, rather than calling it again expecting a
   * fresh store on top of the same process.
   */
  const sessions = new Map<string, CachedVaultSession>();
  const listeners = new Set<(change: VaultChange) => void>();

  function notify(change: VaultChange): void {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch (error) {
        console.error("vault-service: a session change listener threw", error);
      }
    }
  }

  function remove(sessionId: string): void {
    const session = sessions.get(sessionId);
    if (!session) return;
    sessions.delete(sessionId);
    // Revoke, don't just forget: handles already handed out close over this object.
    // Zeroizing the DEK and cached scope keys (same Buffer instances captured scopes
    // hold) makes their decrypts fail closed instead of serving a locked vault.
    session.revoked = true;
    session.dek.fill(0);
    for (const keys of session.scopeKeys.values()) {
      keys.encryptionKey.fill(0);
      keys.indexKey.fill(0);
      keys.sealSeed?.fill(0);
    }
    session.scopeKeys.clear();
    notify({ sessionId, userId: session.userId, unlocked: false });
  }

  function cacheSession(sessionId: string, userId: number, dek: Buffer): void {
    // Overwriting an id revokes the previous entry first: its handles must not
    // keep serving the old user's vault under the recycled id.
    if (sessions.has(sessionId)) remove(sessionId);
    const now = Date.now();
    sessions.set(sessionId, { userId, dek, expiresAt: now + idleTimeoutMs, scopeKeys: new Map(), revoked: false, unlockedAt: now, createdAt: now });
    notify({ sessionId, userId, unlocked: true });
  }

  /** Reading a session resets its idle timeout - an active session shouldn't lock mid-use. */
  function getSession(sessionId: string): CachedVaultSession | undefined {
    return lookup(sessionId, true);
  }

  /** Liveness without extending: status polls and heartbeats must not keep a vault alive forever. */
  function peekSession(sessionId: string): CachedVaultSession | undefined {
    return lookup(sessionId, false);
  }

  function lookup(sessionId: string, extend: boolean): CachedVaultSession | undefined {
    const session = sessions.get(sessionId);
    if (!session) return undefined;

    const now = Date.now();
    if (session.expiresAt < now || now - session.createdAt > absoluteTimeoutMs) {
      remove(sessionId);
      return undefined;
    }

    if (extend) session.expiresAt = now + idleTimeoutMs;
    return session;
  }

  const cache = {
    /**
     * The unlocked vault for this session id, or undefined if it's locked or
     * expired. Counts as the person being active: it restarts the idle
     * timeout. For their own requests (`createRequireVault` uses it).
     */
    getVault(sessionId: string): VaultHandle | undefined {
      const session = getSession(sessionId);
      return session ? toHandle(session) : undefined;
    },

    /**
     * Like `getVault`, but doesn't restart the idle timeout: for what the
     * server does by itself (background jobs, schedules, live-socket
     * heartbeats). With `getVault` there, an open tab or a frequent schedule
     * would keep the vault unlocked up to the absolute limit. module-host's
     * `vaultFor` takes this one.
     */
    peekVault(sessionId: string): VaultHandle | undefined {
      const session = peekSession(sessionId);
      return session ? toHandle(session) : undefined;
    },

    isUnlocked(sessionId: string): boolean {
      return peekSession(sessionId) !== undefined;
    },

    /**
     * Who's unlocked right now: `{ userId, sessionId }` per live session -
     * ids only, never keys. Doesn't extend anyone's idle timeout (a
     * background scheduler listing sessions isn't the user being active).
     */
    unlockedSessions(): { userId: number; sessionId: string }[] {
      const now = Date.now();
      return [...sessions]
        .filter(([, s]) => s.expiresAt >= now && now - s.createdAt <= absoluteTimeoutMs)
        .map(([sessionId, s]) => ({ userId: s.userId, sessionId }));
    },

    dropSession(sessionId: string): void {
      remove(sessionId);
    },

    /** Drops by session-id hash (the DB stores only hashes now): scans live entries, a rare admin path. */
    dropSessionByHash(sessionIdHash: string): void {
      for (const id of sessions.keys()) if (hashSessionId(id) === sessionIdHash) remove(id);
    },

    /**
     * Locks every unlocked vault in this process — the incident-response lever
     * (suspected key/session compromise): every open tab locks at once, logins
     * themselves survive (people unlock again with their passphrase/passkey).
     */
    dropAll(): void {
      for (const [id] of sessions) remove(id);
    },

    /**
     * Locks every session of a user - e.g. when an admin disables the account
     * or logs them out everywhere. `exceptSessionId` keeps the caller's own
     * (after changing their password).
     */
    dropUser(userId: number, exceptSessionId?: string): void {
      for (const [id, session] of sessions) if (session.userId === userId && id !== exceptSessionId) remove(id);
    },

    /**
     * Called whenever a session unlocks or locks (lock, logout, idle
     * timeout - an idle timeout is noticed on the next read or sweep, so
     * up to a minute late). Ids only, never keys. Returns an unsubscribe.
     * module-host uses it to tell open tabs right away.
     */
    onChange(listener: (change: VaultChange) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Sweeps expired sessions periodically, independent of whether anyone reads them. */
    startSweep(): NodeJS.Timeout {
      return setInterval(() => {
        const now = Date.now();
        for (const [id, session] of sessions) {
          if (session.expiresAt < now) remove(id);
        }
      }, SWEEP_INTERVAL_MS);
    },
  };

  internalsByCache.set(cache, { cacheSession, getSession, peekSession });
  return cache;
}

export type SessionCache = ReturnType<typeof createSessionCache>;
