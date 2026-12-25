import { ApiError, useAcceptInvite, useAuthStatus, useInvite, useInviteStartUrl, useLogout } from "@hakeee/vault-service-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Alert, AlertDescription, Button, Input } from "../index.js";

export { inviteTokenFrom } from "./inviteLink.js";
import { useText } from "./text.js";

/**
 * Where an invite link lands. Single mode: choose a login password (then,
 * usually, set up two-step login). OIDC: continue to the identity provider,
 * whose login is then tied to this account by the link itself.
 */
export function InviteScreen({
  token,
  loggedIn,
  oidcProvider = "Zitadel",
  onDone,
}: {
  token: string;
  /** Someone is already logged in in this browser. */
  loggedIn: boolean;
  oidcProvider?: string;
  /** Leave the invite page (accepted, or giving up on it). */
  onDone: () => void;
}) {
  const t = useText();
  const invite = useInvite(token);
  const logout = useLogout();

  if (invite.isPending) return null;
  if (invite.isError) {
    const gone = invite.error instanceof ApiError && invite.error.status === 404;
    return (
      <Frame title={gone ? t("This invite link doesn't work") : t("Couldn't open the invite")}>
        <p className="text-sm text-muted-foreground">
          {gone
            ? t("It has expired or was already used. Ask whoever invited you for a new one.")
            : invite.error instanceof ApiError && invite.error.status === 429
              ? t("Too many tries. Wait a few minutes.")
              : t("Can't reach the server - try again.")}
        </p>
        <Button type="button" variant="secondary" onClick={onDone}>
          {t("Go to the login page")}
        </Button>
      </Frame>
    );
  }
  const { displayName, email, mode } = invite.data;

  if (loggedIn) {
    return (
      <Frame title={t("You're already logged in")}>
        <p className="text-sm text-muted-foreground">{t("This invite is for {email}. To accept it, log out of the account you're using first.", { email })}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={logout.isPending} onClick={() => logout.mutate()}>
            {t("Log out")}
          </Button>
          <Button type="button" variant="secondary" onClick={onDone}>
            {t("Back to the app")}
          </Button>
        </div>
      </Frame>
    );
  }
  return (
    <Frame title={displayName && displayName !== email ? t("Welcome, {name}", { name: displayName }) : t("Welcome")}>
      <p className="text-sm text-muted-foreground">{t("You've been invited as {email}.", { email })}</p>
      {mode === "oidc" ? <OidcAccept token={token} provider={oidcProvider} /> : <PasswordAccept token={token} email={email} onDone={onDone} />}
    </Frame>
  );
}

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

function OidcAccept({ token, provider }: { token: string; provider: string }) {
  const t = useText();
  const url = useInviteStartUrl(token);
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {t("Log in with {provider} to finish. If you don't have a login there yet, check your email for how to set one up.", { provider })}
      </p>
      <Button type="button" onClick={() => window.location.assign(url)}>
        {t("Continue with {provider}", { provider })}
      </Button>
    </>
  );
}

function PasswordAccept({ token, email, onDone }: { token: string; email: string; onDone: () => void }) {
  const t = useText();
  const minLength = useAuthStatus().data?.passwordMinLength ?? 8;
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const accept = useAcceptInvite(token);
  const mismatch = repeat !== "" && password !== repeat;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password.length >= minLength && password === repeat) accept.mutate({ password }, { onSuccess: onDone });
  }

  const error =
    accept.error instanceof ApiError && accept.error.status === 429
      ? t("Too many tries. Wait a few minutes.")
      : accept.error instanceof ApiError && accept.error.status === 404
        ? t("This invite link has expired or was already used. Ask for a new one.")
        : accept.error instanceof ApiError && accept.error.status === 400
          ? t.server(accept.error.message)
          : accept.isError
            ? t("Couldn't accept the invite - try again.")
            : null;

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      {/* The username field lets password managers save the new login under the right email. */}
      <input type="email" value={email} autoComplete="username" readOnly hidden />
      <Input
        type="password"
        autoFocus
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder={t("Choose a password (at least {min} characters)", { min: minLength })}
        aria-label={t("Choose a password")}
        autoComplete="new-password"
      />
      <Input
        type="password"
        value={repeat}
        onChange={(e) => setRepeat(e.target.value)}
        placeholder={t("Repeat it")}
        aria-label={t("Repeat password")}
        autoComplete="new-password"
      />
      {mismatch && <p className="text-sm text-destructive">{t("The passwords don't match.")}</p>}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button type="submit" disabled={accept.isPending || password.length < minLength || password !== repeat}>
        {accept.isPending ? t("Saving…") : t("Set password and continue")}
      </Button>
    </form>
  );
}
