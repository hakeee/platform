import type { FastifyInstance } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { OperationError, type AnyContract, type OperationRef } from "../contract.js";
import { callerOf, type Caller, type CallerAuthFacts, type CallerSession } from "../client.js";
import { ModuleCompositionError } from "../resolve.js";
import type { LiveMessage } from "./live.js";

/**
 * The internal channel between hosts in different processes (an API and a
 * worker, say). Every request carries a shared secret; it's for a private
 * network only and is mounted separately from the public, cookie-auth
 * routes.
 *
 * - `POST /rpc/:contract/:op` - call an operation of a module this host
 *   runs, on behalf of `{ caller, input }`. The caller's contract version
 *   travels in a header; a mismatch is a 409, not a silent misread.
 * - `POST /live` - publish a live message to this host's sockets (a
 *   worker relaying its events to the API, which holds the browsers).
 */

export const SECRET_HEADER = "x-module-secret";
export const VERSION_HEADER = "x-contract-version";

export function sameSecret(provided: unknown, expected: string): boolean {
  if (typeof provided !== "string" || expected.length === 0) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface RemoteDef {
  /** Where the other host's `internalRoutes` are mounted, e.g. `http://worker:3400/internal/m`. */
  readonly url: string;
  readonly secret: string;
  /** Contracts implemented over there; calls to them go over the wire. */
  readonly contracts: readonly AnyContract[];
}

export class ModuleRemoteError extends Error {}

/** Thrown in-process when the remote host reports the caller's vault locked. */
export const REMOTE_LOCKED = 423;

export function createRemoteInvoker(remote: RemoteDef, onLocked: () => never) {
  return async (contract: AnyContract, op: OperationRef, caller: Caller, input: unknown) => {
    let response: Response;
    try {
      response = await fetch(`${remote.url}/rpc/${contract.id}/${op.name}`, {
        method: "POST",
        headers: { "content-type": "application/json", [SECRET_HEADER]: remote.secret, [VERSION_HEADER]: String(contract.version) },
        body: JSON.stringify({ caller: callerOf(caller), input }),
      });
    } catch (error) {
      throw new ModuleRemoteError(`remote host for "${contract.id}" unreachable: ${(error as Error).message}`);
    }
    if (response.ok) return response.json();
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (response.status === REMOTE_LOCKED) onLocked();
    if (response.status === 409) throw new ModuleCompositionError(body.error ?? `contract "${contract.id}" version mismatch`);
    if (response.status === 401) throw new ModuleRemoteError(`remote host for "${contract.id}" rejected the secret`);
    throw new OperationError(response.status, body.error ?? `remote ${contract.id}.${op.name} failed`);
  };
}

/** Who a relayed live message is for: one user's tabs, or everyone in an org (`live: "org"`). */
export type LiveTarget = { readonly userId: number } | { readonly orgId: number };

export async function relayLive(relay: { url: string; secret: string }, to: LiveTarget, message: LiveMessage): Promise<void> {
  const response = await fetch(`${relay.url}/live`, {
    method: "POST",
    headers: { "content-type": "application/json", [SECRET_HEADER]: relay.secret },
    body: JSON.stringify({ ...to, message }),
  });
  if (!response.ok) throw new ModuleRemoteError(`live relay failed: ${response.status}`);
}

export interface InternalHandlers {
  secret: string;
  invoke(contractId: string, opName: string, version: number, caller: Caller, input: unknown): Promise<unknown>;
  publish(to: LiveTarget, message: LiveMessage): void;
}

export function registerInternalRoutes(app: FastifyInstance, handlers: InternalHandlers): void {
  app.addHook("onRequest", async (request, reply) => {
    if (!sameSecret(request.headers[SECRET_HEADER], handlers.secret)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  app.post<{
    Params: { contract: string; op: string };
    Body: { caller?: { userId?: unknown; sessionId?: unknown; orgId?: unknown; auth?: unknown; session?: unknown }; input?: unknown };
  }>("/rpc/:contract/:op", async (request) => {
    const { caller, input } = request.body ?? {};
    if (typeof caller?.userId !== "number" || typeof caller.sessionId !== "string") {
      throw new OperationError(400, "caller { userId, sessionId } required");
    }
    const version = Number(request.headers[VERSION_HEADER]);
    if (caller.orgId !== undefined && typeof caller.orgId !== "number") throw new OperationError(400, "caller.orgId must be a number");
    // Login facts are optional and best-effort: keep only well-typed fields.
    const rawAuth = (caller.auth ?? {}) as { authenticatedAt?: unknown; mfa?: unknown; emailVerified?: unknown };
    const auth: CallerAuthFacts = {
      ...(typeof rawAuth.authenticatedAt === "number" ? { authenticatedAt: rawAuth.authenticatedAt } : {}),
      ...(typeof rawAuth.mfa === "boolean" ? { mfa: rawAuth.mfa } : {}),
      ...(typeof rawAuth.emailVerified === "boolean" ? { emailVerified: rawAuth.emailVerified } : {}),
    };
    // Something acting for the person keeps its limits in the other process too: a session that doesn't parse is refused, never dropped.
    let session: CallerSession | undefined;
    if (caller.session !== undefined) {
      const raw = caller.session as { id?: unknown; label?: unknown; statements?: unknown };
      if (typeof raw?.id !== "string" || typeof raw.label !== "string" || !Array.isArray(raw.statements)) {
        throw new OperationError(400, "caller.session must be { id, label, statements }");
      }
      session = { id: raw.id, label: raw.label, statements: raw.statements as CallerSession["statements"] };
    }
    const who: Caller = {
      userId: caller.userId,
      sessionId: caller.sessionId,
      ...(typeof caller.orgId === "number" && { orgId: caller.orgId }),
      ...(Object.keys(auth).length > 0 && { auth }),
      ...(session && { session }),
    };
    return handlers.invoke(request.params.contract, request.params.op, version, who, input ?? {});
  });

  app.post<{ Body: { userId?: unknown; orgId?: unknown; message?: LiveMessage } }>("/live", async (request) => {
    const { userId, orgId, message } = request.body ?? {};
    if ((typeof userId !== "number" && typeof orgId !== "number") || !message || (message.type !== "event" && message.type !== "jobs")) {
      throw new OperationError(400, "{ userId or orgId, message } required");
    }
    handlers.publish(typeof orgId === "number" ? { orgId } : { userId: userId as number }, message);
    return { ok: true };
  });
}
