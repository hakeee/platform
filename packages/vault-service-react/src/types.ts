import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";

export type AuthMode = "none" | "single" | "oidc";

/** Mid-login: the password is done and a second factor is due ("verify") or must be set up first ("setup"). */
export type MfaStage = "verify" | "setup";

export interface AuthStatus {
  mode: AuthMode;
  authenticated: boolean;
  mfa?: MfaStage;
  /** Logged in on an admin-set temporary password: must change it before anything else. */
  mustChangePassword?: boolean;
  /** The server's configured minimum secret length, so forms gate on the real policy. */
  passwordMinLength?: number;
  /** Anyone may make an account here (`useLogin` with `create: true`). */
  signup?: "open";
  /** Once logged in: the account's email, and whether its ownership was proved. */
  email?: string;
  emailVerified?: boolean;
}

/** What `POST /auth/login` answers: logged in, or on to the second step. */
export type LoginResult = { status: "logged_in" } | { status: "mfa_required"; factors: ("totp" | "passkey")[] } | { status: "mfa_setup_required" };

/**
 * The account this browser is remembered for (`GET /auth/remembered`):
 * the login page offers "Log in as <name> with a passkey" when `passkey`.
 */
export type RememberedAccount = { remembered: false } | { remembered: true; name: string; passkey: boolean };

/** What a passkey login answers: logged in, and whether the same tap unlocked the vault (a vault passkey). */
export interface PasskeyLoginResult {
  status: "logged_in";
  unlocked: boolean;
}

/** What an invite link shows before it's accepted (`GET /auth/invites/:token`). */
export interface InviteInfo {
  mode: AuthMode;
  email: string;
  displayName: string;
  expiresAt: string;
}

/** Why an OIDC login was refused: the `login_error` the server adds when it sends the browser back. */
export type OidcLoginError = "failed" | "not-authorized" | "mfa-required" | "invite-invalid" | "identity-taken" | "use-invite" | "signup-closed" | "disabled";

export interface MfaFactor {
  id: number;
  kind: "totp" | "passkey" | "recovery";
  label: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  /** Recovery codes: how many are left. */
  remaining?: number;
}

export interface MfaStatus {
  stage: MfaStage | "full";
  /** Whether this person must use two-step login. */
  required: boolean;
  kinds: MfaFactor["kind"][];
  /** Only once fully logged in. */
  factors: MfaFactor[];
}

/** After adding an authenticator or passkey: `recoveryCodes` the first time (show them once). */
export interface MfaEnrolled {
  status: "logged_in" | "added";
  recoveryCodes?: string[];
}

export interface VaultStatus {
  unlocked: boolean;
  hasVault: boolean;
  hasPasskey: boolean;
  hasRecoveryKey: boolean;
}

export interface PasskeyRegisterOptions {
  options: PublicKeyCredentialCreationOptionsJSON;
  prfSalt: string;
}

export interface PasskeyAuthOptions {
  options: PublicKeyCredentialRequestOptionsJSON;
  prfSaltByCredentialId: Record<string, string>;
}

/** One live login (`GET /auth/sessions`): metadata only, never keys. */
export interface SessionInfo {
  id: number;
  current: boolean;
  createdAt: string;
  authAt: string;
  lastSeenAt: string;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
}

/** One API token of the logged-in account (`GET /auth/api-tokens`): metadata only, never the token itself. */
export interface ApiTokenInfo {
  id: number;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface VaultMethod {
  id: number;
  method: "password" | "passkey" | "recovery";
  label: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}
