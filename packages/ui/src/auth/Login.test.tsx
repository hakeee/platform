import { VaultServiceProvider } from "@hakeee/vault-service-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoginScreen } from "./Login.js";

/** A server answering `/auth/remembered` with `remembered` and `/auth/forget` with forgetting it. */
function serve(remembered: unknown) {
  let answer = remembered;
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith("/auth/forget")) answer = { remembered: false };
    const body = url.endsWith("/auth/remembered") ? answer : { status: "forgotten" };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function renderLogin() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <VaultServiceProvider baseUrl="">
        <LoginScreen mode="single" />
      </VaultServiceProvider>
    </QueryClientProvider>,
  );
}

describe("open sign-up", () => {
  afterEach(() => vi.unstubAllGlobals());
  function serveOpen(signup?: "open") {
    const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
      const body = url.endsWith("/auth/status") ? { mode: "single", authenticated: false, passwordMinLength: 8, signup } : { remembered: false };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetch);
    return () => fetch.mock.calls.filter(([url]) => url.endsWith("/auth/login")).map(([, init]) => JSON.parse(String(init!.body)));
  }
  const type = (label: string, value: string) => fireEvent.change(screen.getByPlaceholderText(label), { target: { value } });

  it("makes an account with a name; logging in says not to make one", async () => {
    const sent = serveOpen("open");
    renderLogin();
    const create = await screen.findByRole("button", { name: "Create an account" });
    type("Email", "ana@example.com");
    type("Password", "long-enough");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Log in" })));
    fireEvent.click(create);
    type("Your name, as others see it", "Ana");
    type("New password (at least 8 characters)", "short");
    expect(screen.getByRole("button", { name: "Create account" })).toBeDisabled();
    type("New password (at least 8 characters)", "long-enough");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create account" })));
    const ana = { email: "ana@example.com", password: "long-enough" };
    expect(sent()).toEqual([
      { ...ana, create: false },
      { ...ana, name: "Ana", create: true },
    ]);
  });

  it("isn't offered when the server is closed", async () => {
    serveOpen();
    renderLogin();
    await screen.findByPlaceholderText("Password");
    expect(screen.queryByRole("button", { name: "Create an account" })).not.toBeInTheDocument();
  });
});

describe("LoginScreen", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("greets a remembered account with a passkey button, the password one click away", async () => {
    serve({ remembered: true, name: "Jana", passkey: true });
    renderLogin();
    expect(await screen.findByText("Welcome back, Jana")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Log in with a passkey" })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Password")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use password instead" }));
    expect(screen.getByPlaceholderText("Password")).toBeInTheDocument();
  });

  it("forgets the account on 'Not you?'", async () => {
    const fetch = serve({ remembered: true, name: "Jana", passkey: true });
    renderLogin();
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Not Jana?" })));
    expect(await screen.findByPlaceholderText("Password")).toBeInTheDocument();
    expect(fetch.mock.calls.some(([url]) => url === "/auth/forget")).toBe(true);
  });

  it("shows the password form for a stranger or an account without a passkey", async () => {
    serve({ remembered: true, name: "Jana", passkey: false });
    renderLogin();
    expect(await screen.findByPlaceholderText("Password")).toBeInTheDocument();
  });
});
