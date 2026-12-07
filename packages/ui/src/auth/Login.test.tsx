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
