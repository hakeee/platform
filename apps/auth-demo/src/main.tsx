import "./index.css";
import { LanguageProvider } from "@hakeee/i18n/react";
import { createWebHost } from "@hakeee/module-host/web";
import { PortalApp, portalWeb } from "@hakeee/module-portal/web";
import { PlatformApp, ChangePasswordScreen, LoginScreen } from "@hakeee/ui/auth";
import { accessWeb } from "@hakeee/ui/access";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { VaultServiceProvider, useVaultGate } from "@hakeee/vault-service-react";
import { appContract } from "./contract.js";
import { appWeb } from "./pages.js";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

const host = createWebHost({
  modules: [appWeb, accessWeb, portalWeb],
  baseUrl: "/m",
  publicUrl: "/portal",
  liveUrl: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/m/_live`,
  home: appContract.pages.tour,
});

/** Staff app: <PlatformApp> is the whole frame (login → shell, Security, IAM pages). */
function App() {
  return (
    <LanguageProvider language="en" fallbacks={["cs"]}>
      <QueryClientProvider client={queryClient}>
        <VaultServiceProvider baseUrl="">
          <PlatformApp
            host={host}
            title="Auth demo"
            iam
            securityPage={appContract.pages.security}
            themeToggle
            mobileNav
            loginHint={
              <div className="w-full rounded-lg border bg-card p-4 text-sm">
                <p className="font-medium">Demo accounts</p>
                <p className="mt-1 text-muted-foreground">
                  <span className="font-mono text-foreground">owner@example.com</span> — first login creates it (any password ≥ 8 chars).
                </p>
                <p className="text-muted-foreground">
                  Temp staff (forced change): <span className="font-mono text-foreground">temp@example.com / temporary1</span>
                </p>
                <p className="text-muted-foreground">
                  Client: <span className="font-mono text-foreground">anna@example.com / client-temp-1</span> at{" "}
                  <a className="font-medium underline" href="/client-login">
                    /client-login
                  </a>
                </p>
              </div>
            }
          />
        </VaultServiceProvider>
      </QueryClientProvider>
    </LanguageProvider>
  );
}

/** The client's portal: its own page outside the staff app (the magic link opens it). */
function Portal() {
  return (
    <LanguageProvider language="en" fallbacks={["cs"]}>
      <PortalApp baseUrl="/portal" />
    </LanguageProvider>
  );
}

/**
 * The client realm's login page: same ui screens, pointed at the second
 * vault-service instance (/client-auth). A temporary password lands on the
 * forced-change screen; a completed login continues into the portal.
 */
function ClientLogin() {
  const gate = useVaultGate();
  useEffect(() => {
    if (gate.status === "vault-locked" || gate.status === "unlocked") window.location.assign("/portal");
  }, [gate.status]);
  if (gate.status === "password-change-required") return <ChangePasswordScreen onChanged={() => window.location.assign("/portal")} />;
  return <LoginScreen mode="single" />;
}
function ClientLoginPage() {
  return (
    <LanguageProvider language="en" fallbacks={["cs"]}>
      <QueryClientProvider client={queryClient}>
        <VaultServiceProvider baseUrl="/client-auth">
          <ClientLogin />
        </VaultServiceProvider>
      </QueryClientProvider>
    </LanguageProvider>
  );
}

// One root per container, reused when Vite re-executes this entry during an
// HMR update instead of reloading: a second createRoot() on a container the
// first root still owns leaves two roots deleting each other's DOM children,
// which fails commits with
// "removeChild: The node to be removed is not a child of this node".
const container = document.getElementById("root")!;
type RootHolder = { [key: symbol]: ReturnType<typeof createRoot> | undefined };
const rootKey = Symbol.for("hakeee.auth-demo.root");
const holder = container as unknown as RootHolder;
const root = holder[rootKey] ?? createRoot(container);
holder[rootKey] = root;
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    delete holder[rootKey];
    root.unmount();
  });
}
root.render(location.pathname.startsWith("/portal") ? <Portal /> : location.pathname.startsWith("/client-login") ? <ClientLoginPage /> : <App />);
