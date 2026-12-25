import { LanguageProvider } from "@hakeee/i18n/react";
import { VaultServiceProvider } from "@hakeee/vault-service-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LoginScreen } from "./Login.js";
import { useText } from "./text.js";

it("shows the login page in the app's language", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("/auth/login")
        ? new Response(JSON.stringify({ error: "wrong email or password" }), { status: 401, headers: { "content-type": "application/json" } })
        : new Response(JSON.stringify({ remembered: false }), { status: 200, headers: { "content-type": "application/json" } }),
    ),
  );
  render(
    <LanguageProvider language="cs">
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <VaultServiceProvider baseUrl="">
          <LoginScreen mode="single" />
        </VaultServiceProvider>
      </QueryClientProvider>
    </LanguageProvider>,
  );
  fireEvent.change(await screen.findByPlaceholderText("E-mail"), { target: { value: "a@example.com" } });
  fireEvent.change(screen.getByLabelText("Heslo"), { target: { value: "x" } });
  fireEvent.click(screen.getByRole("button", { name: "Přihlásit se" }));
  expect(await screen.findByText("Nesprávný e-mail nebo heslo.")).toBeInTheDocument();
  vi.unstubAllGlobals();
});

it("turns the server's messages into sentences, in Czech where it knows them", () => {
  const inLanguage = (language: string) =>
    renderHook(() => useText(), { wrapper: ({ children }) => <LanguageProvider language={language}>{children}</LanguageProvider> }).result.current;
  expect(inLanguage("cs").server("choose a password of at least 8 characters")).toBe("Zvolte heslo aspoň o 8 znacích.");
  expect(inLanguage("cs").server("wrong code")).toBe("Nesprávný kód.");
  expect(inLanguage("cs").server("something new")).toBe("Something new.");
  expect(inLanguage("en").server("wrong code")).toBe("Wrong code.");
  expect(inLanguage("sv")("Not {name}?", { name: "Eva" })).toBe("Not Eva?");
});
