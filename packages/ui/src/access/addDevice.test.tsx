import { createWebHost, ModuleHostProvider } from "@hakeee/module-host/web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accessWeb, UsersPage } from "./index.js";

// jsdom has none, and Radix's checkbox wants it.
beforeEach(() =>
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  ),
);
afterEach(() => vi.unstubAllGlobals());

const none = {
  canCreateUsers: false,
  canDisableUsers: false,
  canResetPasswords: false,
  canRevokeSessions: false,
  canInvite: false,
  emailsInvites: false,
  canResetMfa: false,
  rolesAtIdp: false,
};

function serve(canCreateServiceUsers: boolean) {
  const made: unknown[] = [];
  const camera = {
    id: 2,
    email: "x@device.internal",
    displayName: "Camera",
    root: false,
    disabled: false,
    service: true,
    login: false,
    mfa: null,
    invite: null,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const op = String(input instanceof Request ? input.url : input)
        .split("/")
        .pop();
      if (op === "createServiceUser") made.push(JSON.parse(String(init?.body)));
      const body =
        op === "users"
          ? made.length
            ? [{ ...camera, roles: [{ name: "device", source: "manual", until: null }] }]
            : []
          : op === "roles"
            ? [{ name: "device", description: "The board's hardware", policies: [] }]
            : op === "settings"
              ? { ...none, canCreateServiceUsers }
              : op === "createServiceUser"
                ? { id: 2, token: "tok_shown_once", expiresAt: null }
                : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ModuleHostProvider host={createWebHost({ modules: [accessWeb], baseUrl: "/m" })} unlocked>
        <UsersPage />
      </ModuleHostProvider>
    </QueryClientProvider>,
  );
  return made;
}

it("adds a device with a role, and shows its token once", async () => {
  const made = serve(true);
  fireEvent.click(await screen.findByRole("button", { name: "Add device" }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Camera" } });
  const submit = screen.getAllByRole("button", { name: "Add device" }).at(-1)!;
  expect(submit).toBeDisabled(); // Without a role it could do nothing.
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(submit);
  expect(await screen.findByDisplayValue("tok_shown_once")).toBeInTheDocument();
  expect(made).toEqual([{ displayName: "Camera", email: expect.stringMatching(/^device-.+@device\.internal$/), roles: ["device"] }]);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByDisplayValue("tok_shown_once")).not.toBeInTheDocument());
});

it("doesn't offer it where the app has no service accounts", async () => {
  serve(false);
  await screen.findByText("Account");
  expect(screen.queryByRole("button", { name: "Add device" })).not.toBeInTheDocument();
});
