import {
  ApiError,
  useAuthStatus,
  useConfirmEmailChange,
  useConfirmEmailLogin,
  useConfirmEmailVerification,
  useConfirmPasswordReset,
} from "@hakeee/vault-service-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Alert, AlertDescription, Button, Input } from "../index.js";

export { emailChangeTokenFrom, emailLoginTokenFrom, emailVerificationTokenFrom, passwordResetTokenFrom } from "./emailLink.js";
import { useText, type Say, type Text } from "./text.js";

function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center p-6 py-10">
      <div className="flex my-auto w-full max-w-sm flex-col gap-3">
        <h1 className="text-2xl font-semibold">{title}</h1>
        {children}
      </div>
    </main>
  );
}

function linkError(t: Say, error: Error | null, otherwise: Text): string | null {
  if (!error) return null;
  if (error instanceof ApiError && error.status === 404) return t("This link has expired or was already used. Ask for a new one.");
  if (error instanceof ApiError && error.status === 429) return t("Too many tries. Wait a few minutes.");
  if (error instanceof ApiError && error.status === 400) return t.server(error.message);
  if (error instanceof ApiError && error.status === 409) return t("An account with that email already exists.");
  return t(otherwise);
}

/**
 * Where a password-reset link lands: choose a new login password. This changes
 * the login password only — the vault passphrase stays as it was (only the
 * recovery key restores that).
 */
export function ResetPasswordScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const t = useText();
  const minLength = useAuthStatus().data?.passwordMinLength ?? 8;
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const reset = useConfirmPasswordReset();
  const mismatch = repeat !== "" && password !== repeat;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password.length >= minLength && password === repeat) reset.mutate({ token, password });
  }

  const error = linkError(t, reset.error, "Couldn't reset your password - try again.");
  return (
    <Frame title={t("Reset your password")}>
      {reset.isSuccess ? (
        <>
          <p className="text-sm text-muted-foreground">
            {t("Your login password is changed. Your vault passphrase is unchanged — log in, then unlock as usual.")}
          </p>
          <Button type="button" onClick={onDone}>
            {t("Go to the login page")}
          </Button>
        </>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-3">
          <Input
            type="password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t("New password (at least {min} characters)", { min: minLength })}
            aria-label={t("New password")}
            autoComplete="new-password"
          />
          <Input
            type="password"
            value={repeat}
            onChange={(e) => setRepeat(e.target.value)}
            placeholder={t("Repeat it")}
            aria-label={t("Repeat new password")}
            autoComplete="new-password"
          />
          {mismatch && <p className="text-sm text-destructive">{t("The passwords don't match.")}</p>}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Button type="submit" disabled={reset.isPending || password.length < minLength || password !== repeat}>
            {reset.isPending ? t("Saving…") : t("Set new password")}
          </Button>
        </form>
      )}
    </Frame>
  );
}

/** Where an email-verification link lands: one tap proves the address. */
export function VerifyEmailScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const t = useText();
  const confirm = useConfirmEmailVerification();
  const error = linkError(t, confirm.error, "Couldn't verify your email - try again.");
  return (
    <Frame title={t("Verify your email")}>
      {confirm.isSuccess ? (
        <>
          <p className="text-sm text-muted-foreground">{t("Your email is verified.")}</p>
          <Button type="button" onClick={onDone}>
            {t("Continue")}
          </Button>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{t("Tap below to prove this address is yours.")}</p>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Button type="button" autoFocus onClick={() => confirm.mutate({ token })} disabled={confirm.isPending}>
            {confirm.isPending ? t("Verifying…") : t("Verify email")}
          </Button>
        </>
      )}
    </Frame>
  );
}

/**
 * Where a passwordless sign-in link lands: one tap logs in (vault locked, as
 * always) — or brings up the second step when the account has (or must have) one.
 */
export function EmailLoginScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const t = useText();
  const confirm = useConfirmEmailLogin();
  const error = linkError(t, confirm.error, "Couldn't sign you in - try again.");
  return (
    <Frame title={t("Sign in")}>
      {confirm.isSuccess ? (
        <>
          <p className="text-sm text-muted-foreground">{t("You're signed in. Unlock your vault as usual — your passphrase, passkey or recovery key.")}</p>
          <Button type="button" onClick={onDone}>
            {t("Continue")}
          </Button>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{t("Tap below to sign in from this link. It works once.")}</p>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Button type="button" autoFocus onClick={() => confirm.mutate({ token })} disabled={confirm.isPending}>
            {confirm.isPending ? t("Signing in…") : t("Sign me in")}
          </Button>
        </>
      )}
    </Frame>
  );
}

/** Where an email-change link (sent to the new address) lands: one tap moves the account. */
export function EmailChangeScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const t = useText();
  const confirm = useConfirmEmailChange();
  const error = linkError(t, confirm.error, "Couldn't change your email - try again.");
  return (
    <Frame title={t("Change your email")}>
      {confirm.isSuccess ? (
        <>
          <p className="text-sm text-muted-foreground">{t("Your account now uses the new email. Other logins were ended — log in again if needed.")}</p>
          <Button type="button" onClick={onDone}>
            {t("Continue")}
          </Button>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{t("Tap below to move your account to this email address.")}</p>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Button type="button" autoFocus onClick={() => confirm.mutate({ token })} disabled={confirm.isPending}>
            {confirm.isPending ? t("Changing…") : t("Use this email")}
          </Button>
        </>
      )}
    </Frame>
  );
}
