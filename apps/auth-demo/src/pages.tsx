/**
 * The auth demo's own pages. Everything here is copy-paste material: each page
 * is a plain component using @hakeee/ui + vault-service-react hooks and (for
 * staff-only data) the demo API routes in server/main.ts, which sit behind
 * the staff session like a real app's routes — a real app adds an IAM action
 * check on top of that authentication. The copy here is English-only by
 * design (the lib screens around it are localized); treat these pages as
 * layout/wiring examples, not string-catalog examples.
 */
import { iamContract } from "@hakeee/module-host/iam";
import { Link, webModule } from "@hakeee/module-host/web";
import { portalContract } from "@hakeee/module-portal/contract";
import { SecurityPage } from "@hakeee/ui/auth";
import { Alert, AlertDescription, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, CopyField, Input, Label } from "@hakeee/ui";
import { useApiTokens, useSessions } from "@hakeee/vault-service-react";
import { Compass, ShieldCheck, Timer, Users } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { DEMO_CLIENTS } from "./clients.js";
import { appContract } from "./contract.js";

/** The module object: hooks/components for this app's contract and the ones it requires. */
const mod = webModule({ contract: appContract, requires: [portalContract, iamContract] });

// --- shared bits ---------------------------------------------------------------------------

/** Re-render every second (for countdowns). */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** "expires in 2h 14m 09s" — or "expired Nm ago". The demo's temporary things, made visible. */
export function Countdown({ to, label }: { to: string; label: string }) {
  const now = useNow();
  const left = Date.parse(to) - now;
  const text =
    left <= 0
      ? "expired"
      : (() => {
          const s = Math.floor(left / 1000);
          const d = Math.floor(s / 86400);
          const h = Math.floor((s % 86400) / 3600);
          const m = Math.floor((s % 3600) / 60);
          const sec = s % 60;
          return `${d > 0 ? `${d}d ` : ""}${h}h ${String(m).padStart(2, "0")}m ${String(sec).padStart(2, "0")}s left`;
        })();
  return (
    <span className="text-sm text-muted-foreground">
      {label}: <span className={`text-base font-semibold tabular-nums ${left <= 0 ? "text-destructive" : "text-foreground"}`}>{text}</span>
    </span>
  );
}

// --- tour ----------------------------------------------------------------------------------

function TourPage() {
  const steps = [
    {
      to: appContract.pages.security,
      title: "Become the owner, unlock, enroll a factor",
      text: "owner@example.com: the first login creates the account (any password \u2265 8 chars) and makes it root. Then set a vault passphrase and enroll a passkey or authenticator under Security.",
    },
    {
      to: appContract.pages.clients,
      title: "Send a portal link, sign a client in",
      text: "On Clients, send Anna a magic link and open it; then sign in at /client-login with her seeded password account and watch the forced password change.",
    },
    {
      to: appContract.pages.timers,
      title: "Watch temporary things expire",
      text: "Sessions, API tokens, open invites and the portal link you just sent, counting down live.",
    },
  ];
  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-semibold">Auth, end to end</h1>
        <p className="mt-1 text-muted-foreground">
          Two realms, one process: staff first, then clients. Everything here is live — credentials, timers, links and all. Restarting the server resets the
          demo to a fresh database.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Start here</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {steps.map((step, i) => (
            <div key={step.title} className="flex flex-wrap items-center gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold">{i + 1}</span>
              <p className="min-w-52 flex-1 text-sm">
                <span className="font-medium">{step.title}.</span> {step.text}
              </p>
              <Button asChild variant="secondary" size="sm">
                <Link to={step.to}>Open</Link>
              </Button>
            </div>
          ))}
          <p className="text-sm">
            Client sign-in lives at{" "}
            <a className="font-medium underline" href="/client-login">
              /client-login
            </a>
            ; the portal itself is at{" "}
            <a className="font-medium underline" href="/portal">
              /portal
            </a>
            .
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Demo accounts</CardTitle>
          <CardDescription>Tap a field to copy. Staff passwords are temporary until changed (forced at first login).</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="space-y-1">
            <p className="font-medium">Owner (staff)</p>
            <CopyField value="owner@example.com" label="Copy email" />
            <p className="text-muted-foreground">First login creates the account — choose any password ≥ 8 chars; it becomes root.</p>
          </div>
          <div className="space-y-1">
            <p className="font-medium">Temp staff (temporary password)</p>
            <CopyField value="temp@example.com" label="Copy email" />
            <CopyField value="temporary1" label="Copy password" />
          </div>
          <div className="space-y-1">
            <p className="font-medium">Anna (client)</p>
            <CopyField value="anna@example.com" label="Copy email" />
            <CopyField value="client-temp-1" label="Copy password" />
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Staff realm</CardTitle>
            <CardDescription>
              vault-service #1 + module-host IAM, closed signup. Everyone else is invited or created by an admin (Access → Users) with a temporary password they
              must change.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>Then unlock the vault, enroll a passkey or authenticator, and mint an API token under Security.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Client realm</CardTitle>
            <CardDescription>
              vault-service #2 — its own database and secrets. Clients are not staff users: they either open a magic link per record, or sign in with a
              staff-provisioned password account in the portal.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>Magic links: sent from the Clients page; the demo prints them in the server console instead of emailing.</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>One more thing to try</CardTitle>
        </CardHeader>
        <CardContent className="text-sm">
          In Access → Users, disable temp@example.com and try logging in as them; then revoke your own other session under Security and watch the other browser
          lose its vault.
        </CardContent>
      </Card>
    </main>
  );
}

// --- clients --------------------------------------------------------------------------------

type ClientAccount = { id: number; email: string; displayName: string; createdAt: string; lastLoginAt: string | null; disabled: boolean; erased: boolean };
type SentLink = { sentTo: string; expiresAt: string; url?: string };

function ClientsPage() {
  const [sent, setSent] = useState<Record<number, SentLink>>({});
  const [sendingId, setSendingId] = useState<number | null>(null);
  const [accounts, setAccounts] = useState<ClientAccount[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formOk, setFormOk] = useState<string | null>(null);

  const loadAccounts = () =>
    fetch("/demo/client-accounts", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { accounts: ClientAccount[] }) => setAccounts(d.accounts))
      .catch(() => setError("Couldn't load client accounts."))
      .finally(() => setAccountsLoading(false));
  useEffect(() => void loadAccounts(), []);

  const sendLink = async (clientId: number) => {
    setError(null);
    setSendingId(clientId);
    try {
      const r = await fetch("/demo/invite", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ subject: `client:${clientId}` }),
      });
      const body = (await r.json().catch(() => ({}))) as SentLink & { error?: string };
      if (!r.ok) return setError(body.error ?? "Couldn't send the link.");
      setSent((s) => ({ ...s, [clientId]: body }));
    } finally {
      setSendingId(null);
    }
  };

  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newName, setNewName] = useState("");
  const createAccount = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormOk(null);
    const r = await fetch("/demo/client-accounts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ email: newEmail, password: newPassword, displayName: newName }),
    });
    if (!r.ok) return setFormError(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't create the account.");
    setNewEmail("");
    setNewPassword("");
    setNewName("");
    setFormOk("Account created — they sign in at /client-login with that temporary password and must change it.");
    void loadAccounts();
  };

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-semibold">Clients</h1>
        <p className="mt-1 text-muted-foreground">
          The app's own records. Each has a portal: staff send a magic link (the panel below, from the portal module), and clients with a password account sign
          in at the client realm instead.
        </p>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {DEMO_CLIENTS.map((c) => (
        <Card key={c.id}>
          <CardHeader>
            <CardTitle>
              {c.name} <span className="text-sm font-normal text-muted-foreground">· {c.dog}</span>
            </CardTitle>
            <CardDescription>
              {c.email} — {c.breed}. {c.note}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <mod.Component of={portalContract.components.PortalAccess} subject={`client:${c.id}`} title={c.name} />
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" variant="secondary" size="sm" disabled={sendingId === c.id} onClick={() => void sendLink(c.id)}>
                  {sendingId === c.id ? "Sending…" : "Send link (demo shows it)"}
                </Button>
              </div>
              {sent[c.id] && (
                <div className="space-y-2">
                  <Countdown to={sent[c.id]!.expiresAt} label={`link to ${sent[c.id]!.sentTo} expires`} />
                  {sent[c.id]!.url && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button asChild size="sm">
                        <a href={sent[c.id]!.url}>Open the portal link</a>
                      </Button>
                      <CopyField value={sent[c.id]!.url!} label="Copy link" className="min-w-52 flex-1" />
                    </div>
                  )}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      ))}

      <Card>
        <CardHeader>
          <CardTitle>Client password accounts</CardTitle>
          <CardDescription>
            Provisioned by staff on the client realm (separate database). The person logs in at <code>/client-login</code> with this temporary password and must
            change it immediately.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {accountsLoading && accounts.length === 0 && <p className="text-sm text-muted-foreground">Loading…</p>}
          {!accountsLoading && accounts.length === 0 && <p className="text-sm text-muted-foreground">None yet.</p>}
          {accounts.map((a) => (
            <div key={a.id} className="flex flex-wrap items-baseline gap-x-3 text-sm">
              <span className="font-medium">{a.email}</span>
              {a.disabled && <Badge variant="destructive">disabled</Badge>}
              {a.erased && <Badge variant="destructive">erased</Badge>}
              <span className="min-w-0 break-all text-muted-foreground">
                created {new Date(a.createdAt).toLocaleDateString()} · last login {a.lastLoginAt ? new Date(a.lastLoginAt).toLocaleString() : "never"}
              </span>
            </div>
          ))}
          {formError && (
            <Alert variant="destructive">
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
          {formOk && (
            <Alert variant="success">
              <AlertDescription>{formOk}</AlertDescription>
            </Alert>
          )}
          <form onSubmit={createAccount} className="flex flex-wrap items-end gap-2 pt-2">
            <div className="min-w-52 flex-1 space-y-1">
              <Label htmlFor="demo-client-email">Email</Label>
              <Input
                id="demo-client-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="client@example.com"
              />
            </div>
            <div className="min-w-52 flex-1 space-y-1">
              <Label htmlFor="demo-client-name">Display name</Label>
              <Input id="demo-client-name" required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Anna Novak" autoComplete="name" />
            </div>
            <div className="min-w-52 flex-1 space-y-1">
              <Label htmlFor="demo-client-password">Temporary password</Label>
              <Input
                id="demo-client-password"
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="at least 8 characters"
                autoComplete="new-password"
              />
            </div>
            <Button type="submit">Create account</Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}

// --- timers ---------------------------------------------------------------------------------

function TimersPage() {
  const sessionsQuery = useSessions();
  const tokensQuery = useApiTokens();
  const sessions = sessionsQuery.data?.sessions ?? [];
  const tokens = tokensQuery.data?.tokens ?? [];
  const users = mod.useModule(iamContract).queries.users.useQuery({});
  const pendingInvites = (users.data ?? []).filter((u) => u.invite?.state === "pending");

  // Portal links sent from this page (the demo route returns the link so you can open it).
  const [sentLinks, setSentLinks] = useState<{ subject: string; sentTo: string; expiresAt: string; url?: string }[]>([]);
  const [sendingTo, setSendingTo] = useState<number | null>(null);
  const sendPortalLink = async (clientId: number) => {
    setSendingTo(clientId);
    try {
      const r = await fetch("/demo/invite", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ subject: `client:${clientId}` }),
      });
      const body = (await r.json().catch(() => ({}))) as { sentTo?: string; expiresAt?: string; url?: string };
      if (r.ok && body.expiresAt)
        setSentLinks((l) => [{ subject: `client:${clientId}`, sentTo: body.sentTo ?? "", expiresAt: body.expiresAt!, url: body.url }, ...l]);
    } finally {
      setSendingTo(null);
    }
  };

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-semibold">Temporary things</h1>
        <p className="mt-1 text-muted-foreground">Everything with an expiry, counting down live: your sessions, API tokens, open invites and portal links.</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Your sessions</CardTitle>
          <CardDescription>
            Logins on all devices (Security page manages them). The 7-day cap is the cookie's; the vault idle-locks much sooner.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {sessionsQuery.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
          {!sessionsQuery.isPending && sessions.length === 0 && <p className="text-sm text-muted-foreground">None listed.</p>}
          {sessions.map((s) => (
            <div key={s.id} className="space-y-0.5 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-3">
                {s.current ? <Badge>this browser</Badge> : null}
                <span className="text-muted-foreground">{s.ip ?? "?"}</span>
                <Countdown to={s.expiresAt} label="session ends" />
              </div>
              <p className="break-all text-xs text-muted-foreground line-clamp-2">{s.userAgent ?? "unknown browser"}</p>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>API tokens</CardTitle>
          <CardDescription>Minted under Security; they die instantly on password change.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {tokensQuery.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
          {!tokensQuery.isPending && tokens.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No tokens yet — mint one under <Link to={appContract.pages.security}>Security</Link>.
            </p>
          )}
          {tokens.map((t) => (
            <div key={t.id} className="flex flex-wrap items-baseline gap-x-3 text-sm">
              <span className="min-w-0 break-all font-medium">{t.name}</span>
              {t.expiresAt ? <Countdown to={t.expiresAt} label="expires" /> : <Badge variant="secondary">never expires</Badge>}
              <span className="text-muted-foreground">{t.lastUsedAt ? `last used ${new Date(t.lastUsedAt).toLocaleString()}` : "never used"}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Open invites</CardTitle>
          <CardDescription>Staff invites from Access → Users count down here until accepted or expired (7 days).</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {users.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
          {!users.isPending && pendingInvites.length === 0 && <p className="text-sm text-muted-foreground">No open invites.</p>}
          {pendingInvites.map((u) => (
            <div key={u.id} className="flex flex-wrap items-baseline gap-x-3 text-sm">
              <span className="min-w-0 break-all font-medium">{u.email}</span>
              <Countdown to={u.invite!.expiresAt} label="invite expires" />
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Portal links</CardTitle>
          <CardDescription>Magic links work once, for 15 minutes. Send one here and watch it count (or from the Clients page).</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {DEMO_CLIENTS.map((c) => (
              <Button key={c.id} type="button" variant="secondary" size="sm" disabled={sendingTo === c.id} onClick={() => void sendPortalLink(c.id)}>
                {sendingTo === c.id ? "Sending…" : `Send to ${c.name.split(" ")[0]}`}
              </Button>
            ))}
          </div>
          {sentLinks.length === 0 && <p className="text-sm text-muted-foreground">Nothing sent yet this visit.</p>}
          {sentLinks.map((l, i) => (
            <div key={`${l.subject}:${i}`} className="flex flex-wrap items-baseline gap-x-3 text-sm">
              <span className="min-w-0 break-all font-medium">{l.sentTo}</span>
              <Countdown to={l.expiresAt} label="link expires" />
              {l.url && (
                <a className="font-medium underline" href={l.url}>
                  Open
                </a>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </main>
  );
}

export const appWeb = mod.define({
  pages: { tour: TourPage, clients: ClientsPage, timers: TimersPage, security: SecurityPage },
  nav: [
    { label: () => "Auth tour", to: appContract.pages.tour, order: 1, icon: Compass },
    { label: () => "Clients", to: appContract.pages.clients, order: 2, icon: Users },
    { label: () => "Timers", to: appContract.pages.timers, order: 3, icon: Timer },
    { label: () => "Security", to: appContract.pages.security, order: 4, icon: ShieldCheck },
  ],
});
