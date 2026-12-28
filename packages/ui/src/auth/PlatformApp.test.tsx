import { createWebHost } from "@hakeee/module-host/web";
import { VaultServiceProvider } from "@hakeee/vault-service-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformApp } from "./PlatformApp.js";

/** The live connection's socket: never opens. */
class QuietSocket {
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

function serve(loggedIn: boolean) {
  let authenticated = loggedIn;
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/auth/logout")) authenticated = false;
    const body = url.endsWith("/auth/status")
      ? { mode: "single", authenticated }
      : url.endsWith("/vault/status")
        ? { unlocked: false, hasVault: true, hasPasskey: false, hasRecoveryKey: false }
        : url.endsWith("/auth/remembered")
          ? { remembered: false }
          : { status: "ok" };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetch);
}

function renderApp() {
  const host = createWebHost({ modules: [], baseUrl: "/m" });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <VaultServiceProvider baseUrl="">
        <PlatformApp
          host={host}
          askForPassphrase={false}
          shell={(account) => (
            <div>
              <p>my own frame, {account.unlocked ? "open" : "locked"}</p>
              <button onClick={account.unlock}>open it</button>
              <button onClick={account.logOut}>leave</button>
            </div>
          )}
        />
      </VaultServiceProvider>
    </QueryClientProvider>,
  );
}

describe("PlatformApp with the app's own shell", () => {
  beforeEach(() => vi.stubGlobal("WebSocket", QuietSocket));
  afterEach(() => vi.unstubAllGlobals());

  it("shows the login and nothing of the shell while logged out", async () => {
    serve(false);
    renderApp();
    expect(await screen.findByPlaceholderText("Password")).toBeInTheDocument();
    expect(screen.queryByText(/my own frame/)).not.toBeInTheDocument();
  });

  it("hands the shell the account's actions", async () => {
    serve(true);
    renderApp();
    expect(await screen.findByText("my own frame, locked")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Log out" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "open it" }));
    expect(await screen.findByPlaceholderText("Passphrase")).toBeInTheDocument();
  });

  it("goes back to the login after logOut", async () => {
    serve(true);
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "leave" }));
    await waitFor(() => expect(screen.queryByText(/my own frame/)).not.toBeInTheDocument());
    expect(await screen.findByPlaceholderText("Password")).toBeInTheDocument();
  });
});

describe("Lock and Unlock", () => {
  beforeEach(() => vi.stubGlobal("WebSocket", QuietSocket));
  afterEach(() => vi.unstubAllGlobals());

  /** Someone whose policies allow `allowed`. */
  function show(allowed: string[], vaultFor?: string) {
    serve(true);
    const plain = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes("/iam/rpc/myAccess")) return plain(input, init);
      const access = { userId: 2, root: false, selfService: [], statements: [{ effect: "allow", actions: allowed }] };
      return new Response(JSON.stringify(access), { status: 200, headers: { "content-type": "application/json" } });
    });
    const host = createWebHost({ modules: [], baseUrl: "/m" });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <VaultServiceProvider baseUrl="">
          <PlatformApp host={host} iam askForPassphrase={false} vaultFor={vaultFor} />
        </VaultServiceProvider>
      </QueryClientProvider>,
    );
  }

  it("are for everyone, or only for who the app says", async () => {
    show(["board:*"], "iam:createUser");
    await screen.findByRole("button", { name: "Log out" });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("button", { name: "Unlock" })).not.toBeInTheDocument();
  });
  it("are there for those", async () => {
    show(["iam:*"], "iam:createUser");
    expect((await screen.findAllByRole("button", { name: "Unlock" })).length).toBeGreaterThan(0);
  });
  it("are there for everyone by default", async () => {
    show([]);
    expect((await screen.findAllByRole("button", { name: "Unlock" })).length).toBeGreaterThan(0);
  });
});
