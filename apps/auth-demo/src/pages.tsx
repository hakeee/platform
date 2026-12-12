/**
 * The auth demo's own pages. Everything here is copy-paste material: each page
 * is a plain component using @hakeee/ui + vault-service-react hooks and (for
 * staff-only data) the demo API routes in server/main.ts, which sit behind
 * the staff session exactly like a real app's own routes would.
 */
import { iamContract } from "@hakeee/module-host/iam";
import { Link, webModule } from "@hakeee/module-host/web";
import { portalContract } from "@hakeee/module-portal/contract";
import { SecurityPage } from "@hakeee/ui/auth";
import { Alert, AlertDescription, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label } from "@hakeee/ui";
import { useApiTokens, useSessions } from "@hakeee/vault-service-react";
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
      {label}: <span className={left <= 0 ? "font-medium text-destructive" : "font-medium text-foreground"}>{text}</span>
    </span>
  );
}

// --- tour ----------------------------------------------------------------------------------

function TourPage() {
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Auth, end to end</h1>
        <p className="mt-1 text-muted-foreground">
          Two realms, one process: staff sign in on the left, clients on the right. Everything below is live — credentials, timers, links and all. Restarting
          the server resets the demo to a fresh database.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Staff realm</CardTitle>
            <CardDescription>
              vault-service #1 + module-host IAM, closed signup. The owner account is created by its first login; everyone else is invited or created by an
              admin (Access → Users) with a temporary password they must change.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>
              <span className="font-medium">owner@example.com</span> — first login creates the account (choose any password ≥ 8 chars); becomes root.
            </p>
            <p>
              <span className="font-medium">temp@example.com / temporary1</span> — seeded staff account on a temporary password: log in and watch the forced
              change.
            </p>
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
            <p>
              <span className="font-medium">anna@example.com / client-temp-1</span> — seeded client account (temporary password, forced change at first login).
              Try it via the Clients page.
            </p>
            <p>Magic links: sent from the Clients page; the demo prints them in the server console instead of emailing.</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Try it in order</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            <li>
              Log in as the owner (above), unlock the vault with a passphrase you choose, then visit <Link to={appContract.pages.security}>Security</Link> and
              enroll a second factor.
            </li>
            <li>
              On <Link to={appContract.pages.clients}>Clients</Link>, send Anna a portal link and open it; then create her a password account (or use the seeded
              one) and watch the forced password change at <span className="font-medium">/client-login</span>.
            </li>
            <li>
              On <Link to={appContract.pages.timers}>Timers</Link>, watch every temporary thing count down: your session, API tokens, open invites and the
              portal link you just sent.
            </li>
            <li>In Access → Users, disable temp@example.com and try logging in as them; then revoke your own other session under Security.</li>
          </ol>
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
  const [accounts, setAccounts] = useState<ClientAccount[]>([]);
  const [error, setError] = useState<string | null>(null);

  const loadAccounts = () =>
    fetch("/demo/client-accounts", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { accounts: ClientAccount[] }) => setAccounts(d.accounts))
      .catch(() => setError("Couldn't load client accounts."));
  useEffect(() => void loadAccounts(), []);

  const sendLink = async (clientId: number) => {
    setError(null);
    const r = await fetch("/demo/invite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ subject: `client:${clientId}` }),
    });
    const body = (await r.json().catch(() => ({}))) as SentLink & { error?: string };
    if (!r.ok) return setError(body.error ?? "Couldn't send the link.");
    setSent((s) => ({ ...s, [clientId]: body }));
  };

  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newName, setNewName] = useState("");
  const createAccount = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const r = await fetch("/demo/client-accounts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ email: newEmail, password: newPassword, displayName: newName }),
    });
    if (!r.ok) return setError(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't create the account.");
    setNewEmail("");
    setNewPassword("");
    setNewName("");
    void loadAccounts();
  };

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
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
            <mod.Component of={portalContract.components.PortalAccess} subject={`client:${c.id}`} />
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="secondary" size="sm" onClick={() => void sendLink(c.id)}>
                Send link (demo shows it)
              </Button>
              {sent[c.id] && (
                <>
                  <Countdown to={sent[c.id]!.expiresAt} label={`link to ${sent[c.id]!.sentTo}`} />
                  {sent[c.id]!.url && (
                    <a className="font-medium underline" href={sent[c.id]!.url}>
                      Open the portal link
                    </a>
                  )}
                </>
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
          {accounts.length === 0 && <p className="text-sm text-muted-foreground">None yet.</p>}
          {accounts.map((a) => (
            <div key={a.id} className="flex flex-wrap items-baseline gap-x-3 text-sm">
              <span className="font-medium">{a.email}</span>
              {a.disabled && <Badge variant="destructive">disabled</Badge>}
              {a.erased && <Badge variant="destructive">erased</Badge>}
              <span className="text-muted-foreground">
                created {new Date(a.createdAt).toLocaleDateString()} · last login {a.lastLoginAt ? new Date(a.lastLoginAt).toLocaleString() : "never"}
              </span>
            </div>
          ))}
          <form onSubmit={createAccount} className="flex flex-wrap items-end gap-2 pt-2">
            <div className="min-w-52 flex-1 space-y-1">
              <Label htmlFor="demo-client-email">Email</Label>
              <Input
                id="demo-client-email"
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="client@example.com"
              />
            </div>
            <div className="min-w-52 flex-1 space-y-1">
              <Label htmlFor="demo-client-name">Display name</Label>
              <Input id="demo-client-name" required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Anna Novak" />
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
  const sessions = useSessions().data?.sessions ?? [];
  const tokens = useApiTokens().data?.tokens ?? [];
  const users = mod.useModule(iamContract).queries.users.useQuery({});
  const pendingInvites = (users.data ?? []).filter((u) => u.invite?.state === "pending");

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Temporary things</h1>
        <p className="mt-1 text-muted-foreground">Everything with an expiry, counting down live: sessions, API tokens and open invites.</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Your sessions</CardTitle>
          <CardDescription>
            Logins on all devices (Security page manages them). The 7-day cap is the cookie's; the vault idle-locks much sooner.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {sessions.length === 0 && <p className="text-sm text-muted-foreground">None listed.</p>}
          {sessions.map((s) => (
            <div key={s.id} className="flex flex-wrap items-baseline gap-x-3 text-sm">
              {s.current ? <Badge>this browser</Badge> : null}
              <span className="text-muted-foreground">
                {s.ip ?? "?"} · {s.userAgent ?? "unknown browser"}
              </span>
              <Countdown to={s.expiresAt} label="session ends" />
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
          {tokens.length === 0 && <p className="text-sm text-muted-foreground">No tokens yet — mint one under Security.</p>}
          {tokens.map((t) => (
            <div key={t.id} className="flex flex-wrap items-baseline gap-x-3 text-sm">
              <span className="font-medium">{t.name}</span>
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
          {pendingInvites.length === 0 && <p className="text-sm text-muted-foreground">No open invites.</p>}
          {pendingInvites.map((u) => (
            <div key={u.id} className="flex flex-wrap items-baseline gap-x-3 text-sm">
              <span className="font-medium">{u.email}</span>
              <Countdown to={u.invite!.expiresAt} label="invite expires" />
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Portal links</CardTitle>
          <CardDescription>Sent from the Clients page — they work once, for 15 minutes. Open one there and watch it count.</CardDescription>
        </CardHeader>
        <CardContent>
          <Link to={appContract.pages.clients} className="font-medium underline">
            Go to Clients to send one
          </Link>
        </CardContent>
      </Card>
    </main>
  );
}

export const appWeb = mod.define({
  pages: { tour: TourPage, clients: ClientsPage, timers: TimersPage, security: SecurityPage },
  nav: [
    { label: () => "Auth tour", to: appContract.pages.tour, order: 1 },
    { label: () => "Clients", to: appContract.pages.clients, order: 2 },
    { label: () => "Timers", to: appContract.pages.timers, order: 3 },
    { label: () => "Security", to: appContract.pages.security, order: 4 },
  ],
});
