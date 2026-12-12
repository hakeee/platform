/**
 * Changes to how someone logs in, for the app to tell them about (e.g. by
 * email), so a change they didn't make doesn't go unnoticed.
 *
 * - `password-changed`: they changed their login password (other sessions ended).
 * - `factor-added` / `factor-removed`: an authenticator app or login passkey.
 * - `recovery-codes-replaced`: a new set of recovery codes (old ones stop working).
 * - `mfa-blocked`: too many wrong second-factor codes; someone may have their password.
 * - `email-verified` / `email-changed`: the account's email address was proved or moved
 *   (a reset link sets the login password only — it never touches the vault passphrase).
 * - `new-device`: a login completed from an ip + user-agent this account hadn't
 *   logged in from before (within the session registry's retention). The first
 *   login of a new account doesn't count — there's nothing to compare against.
 * - `unlock-method-added` / `unlock-method-removed`: a way to open the vault
 *   (passkey, recovery key) was registered or revoked; `passphrase-changed`:
 *   the vault passphrase was re-wrapped under a new one.
 */
export interface SecurityEvent {
  userId: number;
  kind:
    | "password-changed"
    | "factor-added"
    | "factor-removed"
    | "recovery-codes-replaced"
    | "mfa-blocked"
    | "email-verified"
    | "email-changed"
    | "new-device"
    | "unlock-method-added"
    | "unlock-method-removed"
    | "passphrase-changed";
  /** factor-added / factor-removed: which kind of factor. */
  factor?: "totp" | "passkey";
  /** unlock-method-added / unlock-method-removed: which way of opening the vault. */
  method?: "passkey" | "recovery" | "password";
  /** new-device: where the login came from. */
  ip?: string | null;
  /** new-device: the browser (user-agent) that logged in. */
  userAgent?: string | null;
}

/** Runs after the change is saved. Failures are logged, never undo the change. */
export type SecurityEventHandler = (event: SecurityEvent) => void | Promise<void>;

/** Calls the app's handler without letting it break the request. */
export function securityNotifier(handler: SecurityEventHandler | undefined, log: (error: unknown) => void) {
  return (event: SecurityEvent): void => {
    if (!handler) return;
    void Promise.resolve()
      .then(() => handler(event))
      .catch(log);
  };
}

/**
 * Something that happened at the door, for an audit trail (`onAudit` on the
 * auth and vault routes): logins and their failures, second factors,
 * password and passphrase changes, unlocks. Storing them is the app's job.
 */
export interface AuthAuditEvent {
  action:
    | "login" // a finished login (detail: local / oidc)
    | "login.password" // the password step: failed, blocked, refused (disabled), ok (second step follows)
    | "login.mfa" // a wrong or blocked second-factor code
    | "login.passkey" // one-tap passkey login of a remembered browser: failed, blocked, refused (disabled)
    | "logout"
    | "reauth" // the password re-typed on a logged-in session (changing factors)
    | "password.change"
    | "mfa.factor-added"
    | "mfa.factor-removed"
    | "mfa.recovery-codes"
    | "invite.open" // a link that didn't match an open invite
    | "invite.accept"
    | "oidc.refused" // detail: the refusal code
    | "vault.unlock" // detail: passphrase / recovery / passkey
    | "vault.lock"
    | "vault.passphrase-change"
    | "vault.method-added"
    | "vault.method-removed"
    | "password.reset" // detail: requested / ok
    | "email.login" // passwordless sign-in link: requested / ok (a used link then goes through any second step)
    | "email.verify"
    | "email.change"
    | "api-token.create"
    | "api-token.revoke";
  outcome: "ok" | "failed" | "blocked" | "refused";
  /** The account, when known. */
  userId?: number;
  /** Login attempts: the email that was typed (lowercased), also for accounts that don't exist. */
  email?: string;
  /** The client's address (`request.ip`). */
  ip: string;
  detail?: string;
}

export type AuditHandler = (event: AuthAuditEvent) => void | Promise<void>;

/**
 * Calls the app's audit handler; a throwing (or async-rejecting) one is
 * logged, never breaks the request — an async handler's rejection would
 * otherwise surface as an unhandled rejection and crash the process on
 * attacker-triggerable events like failed logins.
 */
export function auditor(handler: AuditHandler | undefined, log: (error: unknown) => void) {
  return (event: AuthAuditEvent): void => {
    if (!handler) return;
    void Promise.resolve()
      .then(() => handler(event))
      .catch(log);
  };
}
