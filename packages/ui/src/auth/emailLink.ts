/**
 * `/…/<segment>/<token>` → the token, for email links. Built by the app as
 * `<web origin>/<segment>/<token>` (like invite links at `…/invite/<token>`).
 */
function tokenFrom(pathname: string, segment: string): string | null {
  return new RegExp(`/${segment}/([A-Za-z0-9_-]{16,})\\/?$`).exec(pathname)?.[1] ?? null;
}

export function passwordResetTokenFrom(pathname: string): string | null {
  return tokenFrom(pathname, "reset-password");
}

export function emailVerificationTokenFrom(pathname: string): string | null {
  return tokenFrom(pathname, "verify-email");
}

export function emailChangeTokenFrom(pathname: string): string | null {
  return tokenFrom(pathname, "change-email");
}

export function emailLoginTokenFrom(pathname: string): string | null {
  return tokenFrom(pathname, "email-login");
}
