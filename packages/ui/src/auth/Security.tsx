import {
  ApiError,
  generateRecoveryKey,
  useAuthStatus,
  useChangeLoginPassword,
  useChangePassword,
  useRequestEmailChange,
  useRequestEmailVerification,
  useRevokeOtherSessions,
  useRevokeSession,
  useSessions,
  useApiTokens,
  useCreateApiToken,
  useRegisterRecoveryKey,
  useRevokeApiToken,
  useRevokeVaultMethod,
  useVaultMethods,
  type ApiTokenInfo,
  type SessionInfo,
  type VaultMethod,
} from "@hakeee/vault-service-react";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "../index.js";
import { WhenUnlocked, useAccessState } from "@hakeee/module-host/web";
import type { ReactNode } from "react";
import { useState, type FormEvent } from "react";
import { copySecretThenClear } from "./clipboard.js";
import { clearRecovered, wasRecovered } from "./recovered.js";
import { AddPasskey } from "./AddPasskey.js";
import { TwoStepLoginCard } from "./TwoStep.js";
import { LockedNotice } from "./Unlock.js";

/**
 * Two-step login (works locked: it's about logging in, not the vault), then
 * the ways this account can unlock its vault, which need it unlocked.
 */
export function SecurityPage() {
  return (
    <main className="flex flex-col items-center gap-4 p-6">
      <h1 className="w-full max-w-xl text-2xl font-semibold">Security</h1>
      <EmailCard />
      <SessionsCard />
      <ApiTokensCard />
      <TwoStepLoginCard />
      <WhenUnlocked fallback={<LockedNotice what="your passkeys, recovery key and passphrase settings" />}>
        <UnlockedSecurityCards />
      </WhenUnlocked>
    </main>
  );
}

function UnlockedSecurityCards() {
  const methods = useVaultMethods();
  const list = methods.data?.methods ?? [];
  const passkeys = list.filter((m) => m.method === "passkey");
  const recovery = list.find((m) => m.method === "recovery");

  return (
    <>
      {methods.isError && (
        <Alert variant="destructive" className="max-w-xl">
          <AlertDescription>Couldn't load your unlock methods.</AlertDescription>
        </Alert>
      )}
      <PasskeysCard passkeys={passkeys} loading={methods.isPending} />
      <RecoveryKeyCard existing={recovery} loading={methods.isPending} />
      <PassphraseCard />
      <LoginPasswordCard />
    </>
  );
}

export function PassphraseCard() {
  const [recovered] = useState(wasRecovered);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const change = useChangePassword();
  const mismatch = confirm !== "" && password !== confirm;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password || mismatch) return;
    change.mutate(password, {
      onSuccess: () => {
        setPassword("");
        setConfirm("");
        clearRecovered();
      },
    });
  }

  return (
    <Card className="w-full max-w-xl">
      <CardHeader>
        <CardTitle>Passphrase</CardTitle>
        <CardDescription>Always works, on any device. If you forget it, only your recovery key gets you back in.</CardDescription>
      </CardHeader>
      <CardContent>
        <PolicyGate action="vault:changePassphrase">
          <form onSubmit={submit} className="flex flex-col gap-3">
            {recovered && !change.isSuccess && (
              <Alert variant="destructive">
                <AlertDescription>You unlocked with your recovery key. Choose a new passphrase now.</AlertDescription>
              </Alert>
            )}
            <Input
              type="password"
              autoFocus={recovered}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="New passphrase (at least 8 characters)"
              autoComplete="new-password"
            />
            <Input
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="Repeat new passphrase"
              autoComplete="new-password"
            />
            {mismatch && <p className="text-sm text-destructive">The passphrases don't match.</p>}
            {change.isError && (
              <Alert variant="destructive">
                <AlertDescription>
                  {change.error instanceof ApiError && change.error.status === 400
                    ? `${change.error.message[0]?.toUpperCase() ?? ""}${change.error.message.slice(1)}.`
                    : "Couldn't change it - try again."}
                </AlertDescription>
              </Alert>
            )}
            {change.isSuccess && <p className="text-sm text-muted-foreground">Passphrase changed. The old one no longer works.</p>}
            <div>
              <Button type="submit" variant="secondary" disabled={change.isPending || password.length < 8 || password !== confirm}>
                {change.isPending ? "Changing…" : "Change passphrase"}
              </Button>
            </div>
          </form>
        </PolicyGate>
      </CardContent>
    </Card>
  );
}

export function PasskeysCard({ passkeys, loading }: { passkeys: VaultMethod[]; loading: boolean }) {
  const revoke = useRevokeVaultMethod();
  const [removing, setRemoving] = useState<VaultMethod | null>(null);

  return (
    <Card className="w-full max-w-xl">
      <CardHeader>
        <CardTitle>Passkeys</CardTitle>
        <CardDescription>Unlock with this device's fingerprint, face or PIN instead of typing the passphrase. Add one per device.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {!loading && passkeys.length === 0 && <p className="text-sm text-muted-foreground">No passkeys yet.</p>}
        {passkeys.map((m) => (
          <div key={m.id} className="flex items-center justify-between gap-3 border-b border-border pb-3 last:border-0">
            <div className="flex flex-col">
              <span className="text-sm font-medium">{m.label ?? "Passkey"}</span>
              <span className="text-xs text-muted-foreground">
                Added {formatDate(m.createdAt)} · {m.lastUsedAt ? `last used ${formatDate(m.lastUsedAt)}` : "never used"}
              </span>
            </div>
            <Button type="button" variant="secondary" size="sm" onClick={() => setRemoving(m)}>
              Remove
            </Button>
          </div>
        ))}
        <PolicyGate action="vault:registerPasskey">
          <AddPasskey />
        </PolicyGate>
      </CardContent>

      <Dialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove passkey?</DialogTitle>
            <DialogDescription>“{removing?.label ?? "Passkey"}” will no longer unlock your vault. Your data isn't affected.</DialogDescription>
          </DialogHeader>
          {revoke.isError && (
            <Alert variant="destructive">
              <AlertDescription>Couldn't remove it - try again.</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={revoke.isPending}
              onClick={() => removing && revoke.mutate(removing.id, { onSuccess: () => setRemoving(null) })}
            >
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

export function RecoveryKeyCard({ existing, loading }: { existing: VaultMethod | undefined; loading: boolean }) {
  // The key exists only in this component's state until it's saved: the
  // server stores it wrapped and can never show it again.
  const [key, setKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const register = useRegisterRecoveryKey();
  // Don't urge creating one when the organization's policy forbids it.
  const recoveryAllowed = useAccessState("vault:setRecoveryKey") === "allowed";

  function start() {
    register.reset();
    setSaved(false);
    setCopied(false);
    setKey(generateRecoveryKey());
  }

  function close() {
    setKey(null);
  }

  async function copy() {
    if (!key) return;
    // Copies, then best-effort clears the clipboard again after 30s (see clipboard.ts).
    if (await copySecretThenClear(key)) setCopied(true);
  }

  return (
    <Card className="w-full max-w-xl">
      <CardHeader>
        <CardTitle>Recovery key</CardTitle>
        <CardDescription>Unlocks your vault if you forget the passphrase. Store it offline: printed, or in a password manager.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {!loading && !existing && recoveryAllowed && (
          <Alert variant="destructive">
            <AlertDescription>You don't have one. If you forget your passphrase, your data can't be recovered.</AlertDescription>
          </Alert>
        )}
        {existing && <p className="text-sm text-muted-foreground">Created {formatDate(existing.createdAt)}.</p>}
        <PolicyGate action="vault:setRecoveryKey">
          <div>
            <Button type="button" variant={existing ? "secondary" : "default"} disabled={loading} onClick={start}>
              {existing ? "Replace recovery key" : "Create recovery key"}
            </Button>
          </div>
        </PolicyGate>
      </CardContent>

      <Dialog open={key !== null} onOpenChange={(open) => !open && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Your recovery key</DialogTitle>
            <DialogDescription>
              This is the only time it's shown.
              {existing && " Saving it replaces your current recovery key, which stops working."}
            </DialogDescription>
          </DialogHeader>
          <code className="select-all break-all rounded-md border border-border bg-muted p-3 text-center font-mono text-sm">{key}</code>
          <div className="flex items-center gap-3">
            <Button type="button" variant="secondary" size="sm" onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id="recovery-saved" checked={saved} onCheckedChange={(v) => setSaved(v === true)} />
            <Label htmlFor="recovery-saved">I've stored it somewhere safe</Label>
          </div>
          {register.isError && (
            <Alert variant="destructive">
              <AlertDescription>Couldn't save it - try again.</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button type="button" disabled={!saved || register.isPending} onClick={() => key && register.mutate(key, { onSuccess: close })}>
              {register.isPending ? "Saving…" : "Save recovery key"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/**
 * The account's email (single mode): prove it owns the address with a link, or
 * move the account to a new address (link to the new address, password re-typed).
 * Without neither route on the server the card says so instead of failing.
 */
export function EmailCard() {
  const status = useAuthStatus().data;
  const verify = useRequestEmailVerification();
  const change = useRequestEmailChange();
  const [newEmail, setNewEmail] = useState("");
  const [current, setCurrent] = useState("");
  if (!status || status.mode !== "single" || !status.email) return null;

  const unavailable = (verify.error instanceof ApiError && verify.error.status === 404) || (change.error instanceof ApiError && change.error.status === 404);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (newEmail && current) change.mutate({ newEmail, currentPassword: current });
  }

  return (
    <Card className="w-full max-w-xl">
      <CardHeader>
        <CardTitle>Email</CardTitle>
        <CardDescription>
          {status.email}
          {status.emailVerified ? " — verified." : " — not verified yet. Verify it so password resets reach you."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {unavailable ? (
          <p className="text-sm text-muted-foreground">Email links aren't enabled on this server.</p>
        ) : (
          <>
            {!status.emailVerified && (
              <>
                {verify.isSuccess && <p className="text-sm text-muted-foreground">We sent a verification link to {status.email}.</p>}
                {verify.isError && (
                  <Alert variant="destructive">
                    <AlertDescription>Couldn't send it — try again.</AlertDescription>
                  </Alert>
                )}
                <div>
                  <Button type="button" variant="secondary" onClick={() => verify.mutate()} disabled={verify.isPending}>
                    {verify.isPending ? "Sending…" : "Send verification link"}
                  </Button>
                </div>
              </>
            )}
            <PolicyGate action="auth:changeEmail">
              <form onSubmit={submit} className="flex flex-col gap-3 border-t border-border pt-3">
                <Input type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="New email" autoComplete="email" />
                <Input
                  type="password"
                  value={current}
                  onChange={(e) => setCurrent(e.target.value)}
                  placeholder="Current password"
                  autoComplete="current-password"
                />
                {change.isSuccess && <p className="text-sm text-muted-foreground">We sent a link to {newEmail} — open it there to finish the change.</p>}
                {change.isError && (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {change.error instanceof ApiError && change.error.status === 401 ? "That's not your current password." : "Couldn't send it — try again."}
                    </AlertDescription>
                  </Alert>
                )}
                <div>
                  <Button type="submit" disabled={change.isPending || !newEmail || !current}>
                    {change.isPending ? "Sending…" : "Send link to new email"}
                  </Button>
                </div>
              </form>
            </PolicyGate>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Device label for a session row: the browser's own string, trimmed to its first part. */
function deviceLabel(session: SessionInfo): string {
  if (session.current) return "This device";
  const ua = session.userAgent?.trim();
  if (!ua) return "Another device";
  const first = ua.split("(")[0]?.trim().replace(/\s+/g, " ");
  return first ? first.slice(0, 60) : "Another device";
}

/** Live logins (devices): sign one out, or everywhere else at once. Works locked - it's about logging in. */
export function SessionsCard() {
  const status = useAuthStatus().data;
  const sessions = useSessions({ enabled: status?.mode !== "none" && status?.authenticated === true });
  const revoke = useRevokeSession();
  const revokeOthers = useRevokeOtherSessions();
  const [confirming, setConfirming] = useState<{ kind: "one"; session: SessionInfo } | { kind: "others" } | null>(null);
  if (!status || status.mode === "none" || !status.authenticated || sessions.isError) return null;
  const list = sessions.data?.sessions ?? [];
  const busy = revoke.isPending || revokeOthers.isPending;

  function confirm() {
    if (!confirming) return;
    if (confirming.kind === "others") revokeOthers.mutate(undefined, { onSuccess: () => setConfirming(null) });
    else revoke.mutate(confirming.session.id, { onSuccess: () => setConfirming(null) });
  }

  return (
    <Card className="w-full max-w-xl">
      <CardHeader>
        <CardTitle>Sessions</CardTitle>
        <CardDescription>Devices signed in to your account. Signing one out ends that login (and locks its vault).</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {sessions.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
        {!sessions.isPending && list.length === 0 && <p className="text-sm text-muted-foreground">No active sessions found.</p>}
        {list.map((session) => (
          <div key={session.id} className="flex items-center justify-between gap-3 border-b border-border pb-3 last:border-0 last:pb-0">
            <div className="min-w-0">
              <span className="text-sm font-medium">{deviceLabel(session)}</span>
              <span className="block text-xs text-muted-foreground line-clamp-2 sm:truncate">
                Signed in {formatDate(session.authAt)} · last seen {formatDate(session.lastSeenAt)}
                {session.ip ? ` · ${session.ip}` : ""}
                {session.current ? " · this device" : ""}
              </span>
            </div>
            {!session.current && (
              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setConfirming({ kind: "one", session })}>
                Sign out
              </Button>
            )}
          </div>
        ))}
        {list.length > 1 && (
          <div>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setConfirming({ kind: "others" })}>
              Sign out everywhere else
            </Button>
          </div>
        )}
      </CardContent>
      <Dialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirming?.kind === "others" ? "Sign out everywhere else?" : "Sign out this device?"}</DialogTitle>
            <DialogDescription>
              {confirming?.kind === "others"
                ? "Every other login ends right away. This device stays signed in."
                : "That login ends right away, and its vault locks. Anything unsaved there is lost."}
            </DialogDescription>
          </DialogHeader>
          {revoke.isError || revokeOthers.isError ? (
            <Alert variant="destructive">
              <AlertDescription>Couldn't sign out — try again.</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setConfirming(null)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={confirm}>
              {busy ? "Signing out…" : "Sign out"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/**
 * API tokens (personal access tokens) for scripts and integrations: they act
 * with this account's permissions but carry no vault, so they reach only
 * non-vault operations. A created token's secret is shown once.
 */
export function ApiTokensCard() {
  const status = useAuthStatus().data;
  const tokens = useApiTokens({ enabled: status?.mode !== "none" && status?.authenticated === true });
  const create = useCreateApiToken();
  const revoke = useRevokeApiToken();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiTokenInfo | null>(null);
  if (!status || status.mode === "none" || !status.authenticated || tokens.isError) return null;
  const list = tokens.data?.tokens ?? [];

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return;
    create.mutate(
      { name: name.trim(), ...(password ? { password } : {}) },
      {
        onSuccess: (result) => {
          setCreated(result.token);
          setPassword("");
        },
      },
    );
  }

  return (
    <Card className="w-full max-w-xl">
      <CardHeader>
        <CardTitle>API tokens</CardTitle>
        <CardDescription>
          For scripts and integrations: a token acts with your permissions, without a vault. Keep it secret — revoke it here if it leaks. Creating one asks for
          your login password, and changing that password revokes every token.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {created ? (
          <>
            <p className="text-sm text-muted-foreground">This is the only time the token is shown. Store it somewhere safe now.</p>
            <code className="select-all break-all rounded-md border border-border bg-muted p-3 text-center font-mono text-sm">{created}</code>
            <div>
              <Button
                type="button"
                onClick={() => {
                  setCreated(null);
                  setName("");
                  create.reset();
                }}
              >
                Done — I've stored it
              </Button>
            </div>
          </>
        ) : (
          <PolicyGate action="auth:createApiToken">
            <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
              <Input
                className="min-w-0 flex-1"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Token name (e.g. laptop script)"
                aria-label="Token name"
              />
              <Input
                type="password"
                className="min-w-0 flex-1"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Login password"
                aria-label="Login password"
                autoComplete="current-password"
              />
              <Button type="submit" disabled={create.isPending || !name.trim()}>
                {create.isPending ? "Creating…" : "Create token"}
              </Button>
            </form>
          </PolicyGate>
        )}
        {create.isError && !created && (
          <Alert variant="destructive">
            <AlertDescription>Couldn't create the token — try again.</AlertDescription>
          </Alert>
        )}
        {tokens.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
        {!tokens.isPending && list.length === 0 && <p className="text-sm text-muted-foreground">No API tokens yet.</p>}
        {list.map((token) => (
          <div key={token.id} className="flex items-center justify-between gap-3 border-b border-border pb-3 last:border-0 last:pb-0">
            <div className="min-w-0">
              <span className="text-sm font-medium">{token.name}</span>
              <span className="block text-xs text-muted-foreground line-clamp-2 sm:truncate">
                Created {formatDate(token.createdAt)}
                {token.lastUsedAt ? ` · last used ${formatDate(token.lastUsedAt)}` : " · never used"}
                {token.expiresAt ? ` · expires ${formatDate(token.expiresAt)}` : ""}
              </span>
            </div>
            <Button type="button" variant="secondary" size="sm" disabled={revoke.isPending} onClick={() => setRevoking(token)}>
              Revoke
            </Button>
          </div>
        ))}
      </CardContent>
      <Dialog open={revoking !== null} onOpenChange={(open) => !open && setRevoking(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke this token?</DialogTitle>
            <DialogDescription>“{revoking?.name}” stops working right away. Anything using it loses access.</DialogDescription>
          </DialogHeader>
          {revoke.isError && (
            <Alert variant="destructive">
              <AlertDescription>Couldn't revoke it — try again.</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setRevoking(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={revoke.isPending}
              onClick={() => revoking && revoke.mutate(revoking.id, { onSuccess: () => setRevoking(null) })}
            >
              {revoke.isPending ? "Revoking…" : "Revoke"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/** The password you log in with (single mode) - separate from the vault passphrase. */
export function LoginPasswordCard() {
  const mode = useAuthStatus().data?.mode;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const change = useChangeLoginPassword();
  if (mode !== "single") return null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    change.mutate({ currentPassword: current, newPassword: next }, { onSuccess: () => (setCurrent(""), setNext("")) });
  }

  return (
    <Card className="w-full max-w-xl">
      <CardHeader>
        <CardTitle>Login password</CardTitle>
        <CardDescription>What you log in with. Change it if someone gave you a temporary one. Your vault passphrase stays the same.</CardDescription>
      </CardHeader>
      <CardContent>
        <PolicyGate action="auth:changePassword">
          <form onSubmit={submit} className="flex flex-col gap-3">
            <Input
              type="password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              placeholder="Current password"
              autoComplete="current-password"
            />
            <Input
              type="password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              placeholder="New password (at least 8 characters)"
              autoComplete="new-password"
            />
            {change.isError && (
              <Alert variant="destructive">
                <AlertDescription>
                  {change.error instanceof ApiError && change.error.status === 401
                    ? "That's not your current password."
                    : change.error instanceof ApiError && change.error.status === 400
                      ? `${change.error.message[0]?.toUpperCase() ?? ""}${change.error.message.slice(1)}.`
                      : "Couldn't change it - try again."}
                </AlertDescription>
              </Alert>
            )}
            {change.isSuccess && <p className="text-sm text-muted-foreground">Login password changed.</p>}
            <div>
              <Button type="submit" variant="secondary" disabled={change.isPending || !current || next.length < 8}>
                Change login password
              </Button>
            </div>
          </form>
        </PolicyGate>
      </CardContent>
    </Card>
  );
}

/**
 * Self-service features an organization's policy can turn off (module-host
 * IAM deny rules). Without IAM everything is allowed. Nothing renders while
 * permissions load, so a feature doesn't flash its "not allowed" note.
 */
function PolicyGate({ action, children }: { action: string; children: ReactNode }) {
  const state = useAccessState(action);
  if (state === "loading") return null;
  if (state === "denied") return <p className="text-sm text-muted-foreground">Your organization's policy doesn't allow this.</p>;
  return <>{children}</>;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
