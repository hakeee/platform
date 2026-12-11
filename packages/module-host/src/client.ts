import type { AnyContract, OperationDef } from "./contract.js";
import type { Input, Output } from "./standardSchema.js";

/**
 * Contract-level call types, shared by both sides. They live in the root
 * entry (not `/server`) so a contract file can export typed helpers over
 * a client - like the ai module's `generateStructured` - without pulling
 * server code into a browser bundle's type-check.
 */

/**
 * What the login behind a call proved, for IAM step-up conditions (`when` on a
 * policy statement). Stamped by the app's auth wiring (e.g. vault-service's
 * `requireCaller`/`requireVault`); absent facts never match a condition.
 */
export interface CallerAuthFacts {
  /** When the login completed, ms epoch (the session's `auth_at`). */
  readonly authenticatedAt?: number;
  /** The login completed a second factor (MFA verify, a passkey login, or an OIDC `amr` with `mfa`). */
  readonly mfa?: boolean;
  /** The account's email ownership was proved. */
  readonly emailVerified?: boolean;
}

/** Who a call is on behalf of. Enough to re-derive any module's own vault scope. */
export interface Caller {
  readonly userId: number;
  readonly sessionId: string;
  /**
   * The organization the call acts in, for apps with several (the host's `orgs` option resolves it from
   * the request; it's never taken from an operation's input). Absent in apps without orgs.
   */
  readonly orgId?: number;
  /** Login facts for policy `when` conditions (step-up auth). Absent where the app doesn't stamp them. */
  readonly auth?: CallerAuthFacts;
}

/** Just the caller's identity, without anything else an object carrying it may hold (a vault, a request). */
export function callerOf(caller: Caller): Caller {
  return {
    userId: caller.userId,
    sessionId: caller.sessionId,
    ...(caller.orgId === undefined ? {} : { orgId: caller.orgId }),
    ...(caller.auth === undefined ? {} : { auth: caller.auth }),
  };
}

type ClientOps<Ops> = {
  readonly [K in keyof Ops]: Ops[K] extends OperationDef ? (caller: Caller, input: Input<Ops[K]["input"]>) => Promise<Output<Ops[K]["output"]>> : never;
};

/** A typed, validated client for one contract (in-process, or remote over the internal channel). */
export interface Client<C extends AnyContract> {
  readonly queries: ClientOps<C["queries"]>;
  readonly commands: ClientOps<C["commands"]>;
}
