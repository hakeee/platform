import { IamAccess } from "@hakeee/module-host/iam/web";
import { LiveConnection, ModuleHostProvider, RouterOutlet, useNav, useNavigateHref, useWebHost, type WebHost } from "@hakeee/module-host/web";
import type { PageRef } from "@hakeee/module-host";
import { useLockVault, useLogout, useRefreshVaultState, useVaultGate, vaultServiceQueryKey } from "@hakeee/vault-service-react";
import { useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Lock, LockOpen, LogOut } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button, ConfirmProvider, PaletteSelect, Sheet, SheetContent, SheetHeader, SheetTitle, ThemeToggle, cn, type PaletteOption } from "../index.js";
import { EmailChangeScreen, EmailLoginScreen, ResetPasswordScreen, VerifyEmailScreen } from "./EmailLink.js";
import { emailChangeTokenFrom, emailLoginTokenFrom, emailVerificationTokenFrom, passwordResetTokenFrom } from "./emailLink.js";
import { InviteScreen } from "./Invite.js";
import { inviteTokenFrom } from "./inviteLink.js";
import { ChangePasswordScreen, LoginScreen } from "./Login.js";
import { MfaSetupScreen, MfaVerifyScreen } from "./TwoStep.js";
import { UnlockProvider, useUnlock, type VaultInfo } from "./Unlock.js";
import { useText } from "./text.js";
import { useVaultShown, VaultForContext } from "./useVaultShown.js";

export interface PlatformAppProps {
  /**
   * Shown under the login screen (e.g. demo accounts, an SSO notice). Renders
   * only while logged out; apps use it for pre-login guidance a first-time
   * visitor needs before they can sign in at all.
   */
  loginHint?: ReactNode;
  /** From module-host's `createWebHost`. */
  host: WebHost;
  /** Shown in the header. */
  title?: ReactNode;
  /** Wrap the app in module-host IAM's `<IamAccess>`, so nav, pages and `useCan` follow the user's permissions. */
  iam?: boolean;
  /** Where to go after a recovery-key unlock to pick a new passphrase - the page rendering `<SecurityPage>`. */
  securityPage?: PageRef;
  /** OIDC mode: the IdP's name on the login button. Default "Zitadel". */
  oidcProvider?: string;
  /** Show a light / dark / system toggle in the header. Off by default: an app needs dark values for every colour it styles itself first. */
  themeToggle?: boolean;
  /** Colour palettes for a picker in the header: `PALETTES` (this package's), and any the app defines in its CSS (`:root[data-palette="<id>"]`). */
  palettes?: PaletteOption[];
  /**
   * Phone layout: below `md`, the nav becomes a bottom tab bar (the first
   * `tabs` nav entries, with their `icon`) and everything else - the rest of
   * the nav, theme, Lock, Log out - moves into a "More" sheet. Default off.
   */
  mobileNav?: boolean | { tabs?: number };
  /**
   * Open the "choose a passphrase" dialog by itself until the user has a
   * vault. Default on; turn it off when everyday use works without one
   * (they set it when something first needs the vault, or via Unlock).
   */
  askForPassphrase?: boolean;
  /**
   * Only people who may do this action (`module:action`) see Lock and Unlock, for apps where the vault is an administrator's business
   * (adding accounts): `vaultFor="iam:createUser"`. Default: everyone. `<SecurityPage>` follows it too.
   */
  vaultFor?: string;
  /**
   * The app's own frame around its pages (its header, nav and a `<RouterOutlet>`), instead of the built-in one. It's
   * rendered once someone is logged in, inside the host, access and unlock providers; login, two-step login, invites
   * and the live connection stay this component's. `title`, `themeToggle`, `palettes` and `mobileNav` then do nothing.
   */
  shell?: (account: AccountActions) => ReactNode;
}

/** What an app's own `shell` needs for its account menu. */
export interface AccountActions {
  /** The vault is open: what's encrypted with it can be read. */
  unlocked: boolean;
  /** Opens the unlock dialog (or, the first time, the one to choose a passphrase). */
  unlock(): void;
  lock(): void;
  /** Ends the login and forgets this account's data in the page. */
  logOut(): void;
}

/**
 * A whole platform app's frame: logged out → `<LoginScreen>`; logged in
 * → the shell (nav from the modules, Lock/Unlock, Log out) and the current
 * page, locked or not. Pages decide what they show while locked
 * (`vault: false` data, `<WhenUnlocked>` / `<LockedNotice>`). Needs
 * `<QueryClientProvider>` and vault-service-react's `<VaultServiceProvider>`
 * above it.
 */
export function PlatformApp({
  host,
  title = "App",
  iam = false,
  securityPage,
  oidcProvider,
  loginHint,
  themeToggle = false,
  palettes,
  // On by default: below md the shell is a bottom tab bar (touch targets,
  // safe-area), never the wrapped desktop header. `mobileNav={false}` opts out.
  mobileNav = true,
  askForPassphrase = true,
  vaultFor,
  shell: ownShell,
}: PlatformAppProps) {
  const t = useText();
  const gate = useVaultGate();
  const queryClient = useQueryClient();
  // An invite link (`/invite/<token>`) shows its own screen until it's accepted or left.
  const [inviteToken, setInviteToken] = useState(() => inviteTokenFrom(window.location.pathname));
  const leaveInvite = () => {
    window.history.replaceState(null, "", window.location.pathname.replace(/invite\/[^/]+\/?$/, ""));
    setInviteToken(null);
  };
  // An email link (`/reset-password/<token>`, `/verify-email/<token>`, `/change-email/<token>`) likewise.
  const [resetToken, setResetToken] = useState(() => passwordResetTokenFrom(window.location.pathname));
  const [verifyToken, setVerifyToken] = useState(() => emailVerificationTokenFrom(window.location.pathname));
  const [changeToken, setChangeToken] = useState(() => emailChangeTokenFrom(window.location.pathname));
  const [loginToken, setLoginToken] = useState(() => emailLoginTokenFrom(window.location.pathname));
  // The token lives in state from here on; scrub it from the URL right away so the
  // address bar / browser history doesn't keep a live reset or sign-in link until
  // the person taps through (the same reason login_error is deleted on sight).
  useEffect(() => {
    if (inviteToken || resetToken || verifyToken || changeToken || loginToken) {
      window.history.replaceState(null, "", window.location.pathname.replace(/\/(invite|reset-password|verify-email|change-email|email-login)\/[^/]+\/?$/, ""));
    }
    // Mount only: the token states are mount-time captures from the URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const leaveEmailLink = () => {
    window.history.replaceState(null, "", window.location.pathname.replace(/\/(reset-password|verify-email|change-email|email-login)\/[^/]+\/?$/, ""));
    setResetToken(null);
    setVerifyToken(null);
    setChangeToken(null);
    setLoginToken(null);
  };
  if (gate.status === "pending") return null;
  if (gate.status === "offline") return <main className="p-6">{t("Can't reach the server.")}</main>;
  if (gate.status === "error")
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-3 p-6">
        <p>{t("Something went wrong checking your session.")}</p>
        <Button type="button" onClick={gate.retry}>
          {t("Try again")}
        </Button>
      </main>
    );
  if (inviteToken) {
    return <InviteScreen token={inviteToken} loggedIn={gate.status !== "login-required"} oidcProvider={oidcProvider} onDone={leaveInvite} />;
  }
  if (resetToken) return <ResetPasswordScreen token={resetToken} onDone={leaveEmailLink} />;
  if (verifyToken) return <VerifyEmailScreen token={verifyToken} onDone={leaveEmailLink} />;
  if (changeToken) return <EmailChangeScreen token={changeToken} onDone={leaveEmailLink} />;
  if (loginToken) return <EmailLoginScreen token={loginToken} onDone={leaveEmailLink} />;
  switch (gate.status) {
    case "login-required":
      // After the password: the second step, or setting one up when it's required and missing.
      if (gate.mfa === "verify") return <MfaVerifyScreen />;
      if (gate.mfa === "setup") return <MfaSetupScreen />;
      return <LoginScreen mode={gate.mode} oidcProvider={oidcProvider} footer={loginHint} />;
    case "password-change-required":
      return <ChangePasswordScreen onChanged={() => void queryClient.invalidateQueries({ queryKey: ["vaultService"] })} />;
    case "vault-locked":
    case "unlocked": {
      const vault: VaultInfo =
        gate.status === "unlocked"
          ? { unlocked: true, hasVault: true, hasPasskey: false, hasRecoveryKey: false }
          : { unlocked: false, hasVault: gate.hasVault, hasPasskey: gate.hasPasskey, hasRecoveryKey: gate.hasRecoveryKey };
      const shell = (
        <Unlocking vault={vault} securityPage={securityPage} askForPassphrase={askForPassphrase}>
          <ConfirmProvider>
            <Account unlocked={vault.unlocked}>
              {ownShell ??
                ((account) => (
                  <Shell
                    title={title}
                    account={account}
                    themeToggle={themeToggle}
                    palettes={palettes}
                    mobileTabs={mobileNav === false ? undefined : mobileNav === true ? 4 : (mobileNav.tabs ?? 4)}
                  />
                ))}
            </Account>
          </ConfirmProvider>
        </Unlocking>
      );
      return (
        <ModuleHostProvider host={host} unlocked={vault.unlocked}>
          {/* Permissions for useCan / nav / page actions; the server enforces them on every call. */}
          <VaultForContext value={vaultFor}>{iam ? <IamAccess>{shell}</IamAccess> : shell}</VaultForContext>
        </ModuleHostProvider>
      );
    }
  }
}

function Unlocking({
  vault,
  securityPage,
  askForPassphrase,
  children,
}: {
  vault: VaultInfo;
  securityPage?: PageRef;
  askForPassphrase: boolean;
  children: ReactNode;
}) {
  const host = useWebHost();
  return (
    <UnlockProvider vault={vault} askForPassphrase={askForPassphrase} onRecovered={securityPage ? () => host.history.push(host.href(securityPage)) : undefined}>
      {children}
    </UnlockProvider>
  );
}

/** The live connection and the account's actions, whichever frame is drawn. */
function Account({ unlocked, children }: { unlocked: boolean; children: (account: AccountActions) => ReactNode }) {
  const logout = useLogout();
  const lock = useLockVault();
  const unlock = useUnlock();
  const refresh = useRefreshVaultState();
  const queryClient = useQueryClient();
  const host = useWebHost();
  // Module data from this account must not show up for the next login, and
  // the next login shouldn't land on a page this account happened to be on.
  const logOut = () =>
    logout.mutate(undefined, {
      onSuccess: (result) => {
        queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== vaultServiceQueryKey[0] });
        // RP-initiated logout: the IdP ends its session too, then sends the browser back.
        if (result.logoutUrl) window.location.assign(result.logoutUrl);
        else host.history.push("/");
      },
    });
  return (
    <>
      {/* Also reports locks from elsewhere (another tab, the idle timeout) right away. */}
      <LiveConnection onVaultChange={(nowUnlocked) => nowUnlocked !== unlocked && refresh()} />
      {children({ unlocked, unlock: unlock.open, lock: () => lock.mutate(), logOut })}
    </>
  );
}

function Shell({
  title,
  account: { unlocked, unlock, lock, logOut },
  themeToggle,
  palettes,
  mobileTabs,
}: {
  title: ReactNode;
  account: AccountActions;
  themeToggle: boolean;
  palettes?: PaletteOption[];
  /** Set: phone layout with this many bottom tabs. */
  mobileTabs?: number;
}) {
  const t = useText();
  const nav = useNav();
  const go = useNavigateHref();
  const vault = useVaultShown();
  const mobile = mobileTabs !== undefined;
  return (
    <div className={cn("min-h-dvh", mobile && "pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0")}>
      {/* Wraps instead of overflowing when an app has more nav entries than fit on one line. */}
      <header
        className={cn(
          "sticky top-0 z-30 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-border bg-background/95 px-6 py-3 backdrop-blur",
          mobile && "hidden md:flex",
        )}
      >
        <nav className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-semibold">{title}</span>
          {nav.map((item) => (
            <a
              key={item.href}
              href={item.href}
              onClick={go(item.href)}
              className={item.active ? "text-sm font-medium" : "text-sm text-muted-foreground hover:text-foreground"}
            >
              {item.label}
            </a>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          {palettes && palettes.length > 0 && <PaletteSelect palettes={palettes} />}
          {themeToggle && <ThemeToggle />}
          {!vault ? null : unlocked ? (
            <Button type="button" variant="secondary" size="sm" onClick={lock}>
              {t("Lock")}
            </Button>
          ) : (
            <Button type="button" size="sm" onClick={unlock}>
              {t("Unlock")}
            </Button>
          )}
          <Button type="button" variant="secondary" size="sm" onClick={logOut}>
            {t("Log out")}
          </Button>
        </div>
      </header>
      {mobile && (
        <MobileNav
          title={title}
          tabs={mobileTabs}
          vault={vault}
          unlocked={unlocked}
          themeToggle={themeToggle}
          palettes={palettes}
          onLock={lock}
          onUnlock={unlock}
          onLogOut={logOut}
        />
      )}
      <RouterOutlet
        notFound={<main className="p-6">{t("Nothing here.")}</main>}
        forbidden={<main className="p-6">{t("You don't have access to this page.")}</main>}
      />
    </div>
  );
}

/**
 * Phone chrome: a slim title bar on top, tabs at the bottom (thumb reach),
 * and a "More" sheet for the nav entries that don't fit plus the account
 * actions.
 */
function MobileNav({
  title,
  tabs,
  vault,
  unlocked,
  themeToggle,
  palettes,
  onLock,
  onUnlock,
  onLogOut,
}: {
  title: ReactNode;
  tabs: number;
  /** Show Lock and Unlock. */
  vault: boolean;
  unlocked: boolean;
  themeToggle: boolean;
  palettes?: PaletteOption[];
  onLock(): void;
  onUnlock(): void;
  onLogOut(): void;
}) {
  const t = useText();
  const nav = useNav();
  const go = useNavigateHref();
  const [moreOpen, setMoreOpen] = useState(false);
  const shown = nav.slice(0, tabs);
  const rest = nav.slice(tabs);
  const moreActive = rest.some((item) => item.active);
  const tabClass = (active: boolean) =>
    cn(
      "flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 bg-transparent px-1 py-2 text-[11px] font-medium transition-colors",
      active ? "text-primary" : "text-muted-foreground hover:text-foreground",
    );

  return (
    <>
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-border bg-background/95 px-4 py-2.5 backdrop-blur md:hidden">
        <span className="font-semibold">{title}</span>
        {vault && !unlocked && (
          <Button type="button" size="sm" onClick={onUnlock}>
            <LockOpen className="h-4 w-4" /> {t("Unlock")}
          </Button>
        )}
      </header>
      <nav
        aria-label={t("Main")}
        className="fixed inset-x-0 bottom-0 z-40 flex border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        {shown.map((item) => {
          const Icon = item.icon;
          return (
            <a key={item.href} href={item.href} onClick={go(item.href)} aria-current={item.active ? "page" : undefined} className={tabClass(item.active)}>
              {Icon ? <Icon className="h-5 w-5" /> : <span className="h-5" />}
              <span className="max-w-full truncate">{item.label}</span>
            </a>
          );
        })}
        <button type="button" onClick={() => setMoreOpen(true)} className={tabClass(moreActive)} aria-haspopup="dialog">
          <Ellipsis className="h-5 w-5" />
          <span>{t("More")}</span>
        </button>
      </nav>
      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>{t("More")}</SheetTitle>
          </SheetHeader>
          {rest.length > 0 && (
            <div className="flex flex-col">
              {rest.map((item) => {
                const Icon = item.icon;
                return (
                  <a
                    key={item.href}
                    href={item.href}
                    onClick={(event) => {
                      go(item.href)(event);
                      setMoreOpen(false);
                    }}
                    aria-current={item.active ? "page" : undefined}
                    className={cn(
                      "flex items-center gap-3 rounded-lg px-3 py-3 text-sm font-medium hover:bg-accent",
                      item.active ? "text-primary" : "text-foreground",
                    )}
                  >
                    {Icon && <Icon className="h-5 w-5 text-muted-foreground" />}
                    {item.label}
                  </a>
                );
              })}
            </div>
          )}
          {(themeToggle || (palettes && palettes.length > 0)) && (
            <div className="flex items-center justify-between gap-2 border-t border-border pt-4">
              <span className="text-sm text-muted-foreground">{t("Appearance")}</span>
              <div className="flex items-center gap-2">
                {palettes && palettes.length > 0 && <PaletteSelect palettes={palettes} />}
                {themeToggle && <ThemeToggle />}
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 border-t border-border pt-4">
            {!vault ? null : unlocked ? (
              <Button type="button" variant="secondary" onClick={() => (onLock(), setMoreOpen(false))}>
                <Lock className="h-4 w-4" /> {t("Lock")}
              </Button>
            ) : (
              <Button type="button" onClick={() => (onUnlock(), setMoreOpen(false))}>
                <LockOpen className="h-4 w-4" /> {t("Unlock")}
              </Button>
            )}
            <Button type="button" variant="secondary" onClick={onLogOut}>
              <LogOut className="h-4 w-4" /> {t("Log out")}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
