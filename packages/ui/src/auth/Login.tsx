import {
  ApiError,
  PasskeyUnsupportedError,
  useDiscoverablePasskeyLogin,
  useForgetAccount,
  useLogin,
  useOidcLoginUrl,
  useOidcProviders,
  usePasskeyLogin,
  useAuthStatus,
  useChangeLoginPassword,
  useRememberedAccount,
  useRequestEmailLogin,
  useRequestPasswordReset,
  type AuthMode,
  type OidcLoginError,
} from "@hakeee/vault-service-react";
import { KeyRound } from "lucide-react";
import { Alert, AlertDescription, Button, Input } from "../index.js";
import { useState, type FormEvent, type ReactNode } from "react";
import { useText, type Say } from "./text.js";

/**
 * Email + password, or the OIDC button, depending on the server's auth mode.
 * `oidcProvider` names the IdP on the button. A browser that logged in
 * before is greeted by name with a passkey button instead, when the server
 * has `passkeyLogin` and the account has a passkey (the password form stays
 * one click away).
 */
export function LoginScreen({ mode, oidcProvider = "Zitadel", footer }: { mode: AuthMode; oidcProvider?: string; footer?: ReactNode }) {
  return mode === "oidc" ? (
    <OidcLogin provider={oidcProvider} footer={footer} />
  ) : (
    <RememberedLogin>
      <PasswordLogin footer={footer} />
    </RememberedLogin>
  );
}

/**
 * For apps with their own password form (`single` mode): a browser that
 * logged in before is greeted by name with a passkey button (one tap logs in
 * and unlocks), "Use password instead" shows `children`, "Not you?" forgets
 * the account. Everyone else gets `children` straight away. Needs
 * `passkeyLogin` on the server's auth routes; without it, always `children`.
 */
export function RememberedLogin({ children }: { children: ReactNode }) {
  const remembered = useRememberedAccount();
  const [usePassword, setUsePassword] = useState(false);
  // A short wait for the answer, so the password form doesn't flash first. A server without the route answers 404: the form.
  if (remembered.isPending) return null;
  const account = remembered.data;
  if (account?.remembered && account.passkey && !usePassword) return <PasskeyLogin name={account.name} onUsePassword={() => setUsePassword(true)} />;
  return <>{children}</>;
}

function PasskeyLogin({ name, onUsePassword }: { name: string; onUsePassword: () => void }) {
  const t = useText();
  const login = usePasskeyLogin();
  const forget = useForgetAccount();
  const error = passkeyLoginError(t, login.error);
  return (
    <main className="flex min-h-dvh flex-col items-center p-6 py-10">
      <div className="flex my-auto w-full max-w-sm flex-col gap-3">
        <h1 className="text-2xl font-semibold">{t("Welcome back, {name}", { name })}</h1>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <Button type="button" autoFocus onClick={() => login.mutate()} disabled={login.isPending || forget.isPending}>
          <KeyRound aria-hidden />
          {login.isPending ? t("Waiting for the passkey…") : t("Log in with a passkey")}
        </Button>
        <div className="flex justify-between">
          <Button type="button" variant="link" className="px-0" onClick={onUsePassword}>
            {t("Use password instead")}
          </Button>
          <Button type="button" variant="link" className="px-0" onClick={() => forget.mutate()} disabled={forget.isPending}>
            {t("Not {name}?", { name })}
          </Button>
        </div>
      </div>
    </main>
  );
}

function passkeyLoginError(t: Say, error: Error | null): string | null {
  if (!error) return null;
  if (error instanceof PasskeyUnsupportedError) return t.server(error.message);
  if (error.name === "NotAllowedError") return null; // dismissed the browser prompt
  if (error instanceof ApiError) {
    if (error.status === 401) return t("That passkey didn't work. Try another one, or use your password.");
    if (error.status === 429) return t("Too many failed attempts. Wait a few minutes and try again.");
    if (error.status === 403) return t("Your account is disabled.");
    if (error.status === 400) return t("That took too long. Try again.");
    if (error.status === 404) return t("There's no passkey to log in with here. Use your password.");
  }
  return t("Couldn't reach the server - try again.");
}

/**
 * The reason a refused OIDC login came back with (`?login_error=<code>`),
 * read once and removed from the address bar. Only known codes map to text:
 * anyone can craft that link, so it never shows words from the URL.
 */
function takeLoginError(t: Say, provider: string): string | null {
  const url = new URL(window.location.href);
  const code = url.searchParams.get("login_error") as OidcLoginError | null;
  if (code === null) return null;
  url.searchParams.delete("login_error");
  window.history.replaceState(window.history.state, "", url);
  const messages: Record<OidcLoginError, string> = {
    failed: t("The login didn't go through. Try again."),
    "not-authorized": t("Your account isn't allowed into this app. Ask an admin for access."),
    "mfa-required": t("This app needs two-step login. Set it up in your {provider} account, then log in again.", { provider }),
    "invite-invalid": t("That invite link has expired or was already used. Ask for a new one."),
    "identity-taken": t("That {provider} login is already tied to another account here.", { provider }),
    "use-invite": t("An account with your email already exists. Open the invite link you were sent."),
    "signup-closed": t("There's no account for you here. Ask an admin for an invite."),
    disabled: t("Your account is disabled."),
  };
  return messages[code] ?? messages.failed;
}

function OidcLogin({ provider, footer }: { provider: string; footer?: ReactNode }) {
  const t = useText();
  const baseUrl = useOidcLoginUrl();
  const urlFor = (id?: string) => (id ? `${baseUrl}?provider=${encodeURIComponent(id)}` : baseUrl);
  const providers = useOidcProviders().data?.providers ?? [];
  const [error] = useState(() => takeLoginError(t, provider));
  return (
    <main className="flex min-h-dvh flex-col items-center p-6 py-10">
      <div className="flex my-auto w-full max-w-sm flex-col gap-3">
        <h1 className="text-2xl font-semibold">{t("Log in")}</h1>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {providers.length > 1 ? (
          providers.map((p) => (
            <form key={p.id} method="post" action={urlFor(p.id)}>
              <Button type="submit" className="w-full">
                {t("Log in with {provider}", { provider: p.label })}
              </Button>
            </form>
          ))
        ) : providers.length === 1 ? (
          <form method="post" action={urlFor(providers[0]!.id)}>
            <Button type="submit" className="w-full">
              {t("Log in with {provider}", { provider: providers[0]!.label })}
            </Button>
          </form>
        ) : (
          <form method="post" action={urlFor()}>
            <Button type="submit" className="w-full">
              {t("Log in with {provider}", { provider })}
            </Button>
          </form>
        )}
        {footer}
      </div>
    </main>
  );
}

/** "Forgot your password?": asks the server to email a reset link. The answer never reveals whether the account exists. */
function ForgotPassword({ initialEmail, onBack }: { initialEmail: string; onBack: () => void }) {
  const t = useText();
  const [email, setEmail] = useState(initialEmail);
  const reset = useRequestPasswordReset();
  const signInLink = useRequestEmailLogin();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (email) reset.mutate({ email });
  }

  const failed = reset.error ?? signInLink.error;
  const error =
    failed instanceof ApiError && failed.status === 404
      ? t("That isn't available on this server. Ask an admin to reset it.")
      : failed instanceof ApiError && failed.status === 429
        ? t("Too many tries. Wait a few minutes and try again.")
        : failed
          ? t("Couldn't reach the server - try again.")
          : null;
  const sent = reset.isSuccess ? "reset" : signInLink.isSuccess ? "login" : null;

  return (
    <main className="flex min-h-dvh flex-col items-center p-6 py-10">
      <form onSubmit={submit} className="flex my-auto w-full max-w-sm flex-col gap-3">
        <h1 className="text-2xl font-semibold">{t("Reset your password")}</h1>
        {sent === "reset" ? (
          <p className="text-sm text-muted-foreground">
            {t(
              "If an account exists for {email}, we sent it a reset link. The link changes your login password only — your vault passphrase stays as it was.",
              { email },
            )}
          </p>
        ) : sent === "login" ? (
          <p className="text-sm text-muted-foreground">
            {t(
              "If an account exists for {email}, we sent it a sign-in link. It works for a few minutes, lands on your locked vault — unlock with your passphrase as usual. A second factor, if you have one, is still asked for.",
              { email },
            )}
          </p>
        ) : (
          <>
            <Input
              type="email"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t("Email")}
              aria-label={t("Email")}
              autoComplete="email"
            />
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <Button type="submit" disabled={reset.isPending || !email}>
              {reset.isPending ? t("Sending…") : t("Send reset link")}
            </Button>
            <Button type="button" variant="secondary" disabled={signInLink.isPending || !email} onClick={() => email && signInLink.mutate({ email })}>
              {signInLink.isPending ? t("Sending…") : t("Email me a sign-in link instead")}
            </Button>
          </>
        )}
        <Button type="button" variant="link" className="px-0" onClick={onBack}>
          {t("Back to log in")}
        </Button>
      </form>
    </main>
  );
}

/** Forced password change: logged in on an admin-set temporary password (see vault-service AUTH.md). */
export function ChangePasswordScreen({ onChanged }: { onChanged: () => void }) {
  const t = useText();
  const minLength = useAuthStatus().data?.passwordMinLength ?? 8;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const change = useChangeLoginPassword();
  const error =
    change.error instanceof ApiError && change.error.status === 401
      ? t("That's not your current password.")
      : change.error instanceof ApiError && change.error.status === 400
        ? t.server(change.error.message)
        : change.error instanceof ApiError && change.error.status === 429
          ? t("Too many tries. Wait a few minutes and try again.")
          : change.isError
            ? t("Couldn't change it - try again.")
            : null;
  return (
    <main className="flex min-h-dvh flex-col items-center p-6 py-10">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (current && next.length >= minLength && next === repeat) change.mutate({ currentPassword: current, newPassword: next }, { onSuccess: onChanged });
        }}
        className="flex my-auto w-full max-w-sm flex-col gap-3"
      >
        <h1 className="text-2xl font-semibold">{t("Choose a new password")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("You logged in with a temporary password set by an admin. Pick your own before doing anything else.")}
        </p>
        <Input
          type="password"
          autoFocus
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          placeholder={t("Temporary password")}
          aria-label={t("Temporary password")}
          autoComplete="current-password"
        />
        <Input
          type="password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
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
        {repeat !== "" && next !== repeat && <p className="text-sm text-destructive">{t("The passwords don't match.")}</p>}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <Button type="submit" disabled={change.isPending || !current || next.length < minLength || next !== repeat}>
          {change.isPending ? t("Changing…") : t("Change password")}
        </Button>
      </form>
    </main>
  );
}

/** With open signup: a name, an email and a password make an account and log in. */
function CreateAccount({ initialEmail, minLength, onBack }: { initialEmail: string; minLength: number; onBack: () => void }) {
  const t = useText();
  const [name, setName] = useState("");
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const create = useLogin();
  const ready = !!name.trim() && !!email && password.length >= minLength;
  const status = create.error instanceof ApiError ? create.error.status : undefined;
  const error = !create.isError
    ? null
    : status === 401
      ? t("That didn't work. If you already have an account with this email, log in instead.")
      : status === 429
        ? t("Too many tries. Wait a few minutes and try again.")
        : status === 400
          ? t.server(create.error.message)
          : t("Couldn't reach the server - try again.");
  return (
    <main className="flex min-h-dvh flex-col items-center p-6 py-10">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) create.mutate({ name: name.trim(), email, password, create: true });
        }}
        className="flex my-auto w-full max-w-sm flex-col gap-3"
      >
        <h1 className="text-2xl font-semibold">{t("Create an account")}</h1>
        <Input
          autoFocus
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("Your name, as others see it")}
          aria-label={t("Your name, as others see it")}
          autoComplete="name"
        />
        <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("Email")} aria-label={t("Email")} autoComplete="email" />
        <Input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t("New password (at least {min} characters)", { min: minLength })}
          aria-label={t("New password")}
          autoComplete="new-password"
        />
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <Button type="submit" disabled={create.isPending || !ready}>
          {create.isPending ? t("Creating the account…") : t("Create account")}
        </Button>
        <Button type="button" variant="link" className="px-0" onClick={onBack}>
          {t("Already have an account? Log in")}
        </Button>
      </form>
    </main>
  );
}

function PasswordLogin({ footer }: { footer?: ReactNode }) {
  const t = useText();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [other, setOther] = useState<"forgot" | "create" | null>(null);
  const status = useAuthStatus().data;
  const open = status?.signup === "open";
  const login = useLogin();
  const discoverable = useDiscoverablePasskeyLogin();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Where anyone can make an account, a mistyped email shouldn't.
    if (email && password) login.mutate({ email, password, ...(open ? { create: false } : {}) });
  }

  if (other === "forgot") return <ForgotPassword initialEmail={email} onBack={() => setOther(null)} />;
  if (other === "create") return <CreateAccount initialEmail={email} minLength={status?.passwordMinLength ?? 8} onBack={() => setOther(null)} />;

  const loginError =
    login.error instanceof ApiError && login.error.status === 401
      ? t("Wrong email or password.")
      : login.error instanceof ApiError && login.error.status === 429
        ? t("Too many failed attempts. Wait a few minutes and try again.")
        : login.error instanceof ApiError && login.error.status === 400
          ? t.server(login.error.message)
          : login.isError
            ? t("Couldn't reach the server - try again.")
            : null;
  const error = loginError ?? passkeyLoginError(t, discoverable.error);

  return (
    <main className="flex min-h-dvh flex-col items-center p-6 py-10">
      <form onSubmit={submit} className="flex my-auto w-full max-w-sm flex-col gap-3">
        <h1 className="text-2xl font-semibold">{t("Log in")}</h1>
        <Input type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("Email")} autoComplete="email" />
        <Input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t("Password")}
          aria-label={t("Password")}
          autoComplete="current-password"
        />
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <Button type="submit" disabled={login.isPending || !email || !password}>
          {login.isPending ? t("Logging in…") : t("Log in")}
        </Button>
        <Button type="button" variant="secondary" onClick={() => discoverable.mutate()} disabled={discoverable.isPending}>
          <KeyRound aria-hidden />
          {discoverable.isPending ? t("Waiting for the passkey…") : t("Log in with a passkey instead")}
        </Button>
        {open && (
          <Button type="button" variant="secondary" onClick={() => setOther("create")}>
            {t("Create an account")}
          </Button>
        )}
        <Button type="button" variant="link" className="px-0" onClick={() => setOther("forgot")}>
          {t("Forgot your password?")}
        </Button>
        {footer}
      </form>
    </main>
  );
}
