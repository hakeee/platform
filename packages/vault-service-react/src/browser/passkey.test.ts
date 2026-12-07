import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@simplewebauthn/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/browser")>()),
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
}));

import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { VaultServiceClient } from "../client.js";
import { loginWithPasskey, PasskeyUnsupportedError, registerPasskey } from "./passkey.js";

const PRF_OUTPUT = new Uint8Array([1, 2, 3]).buffer;

function fakeClient() {
  const request = vi.fn(async (path: string, _init?: RequestInit): Promise<unknown> => {
    if (path === "/vault/methods/passkey/register-options") {
      return { options: { rp: { id: "localhost", name: "Test" }, challenge: "c" }, prfSalt: "c2FsdA" };
    }
    return { status: "registered" };
  });
  return { client: { baseUrl: "", request } as unknown as VaultServiceClient, request };
}

function registration(prf: unknown) {
  return { id: "cred-1", clientExtensionResults: { prf } } as never;
}

describe("registerPasskey", () => {
  beforeEach(() => vi.mocked(startAuthentication).mockReset());

  it("uses the PRF output returned at creation", async () => {
    vi.mocked(startRegistration).mockResolvedValueOnce(registration({ enabled: true, results: { first: PRF_OUTPUT } }));
    const { client, request } = fakeClient();

    await registerPasskey(client, "device");

    expect(startAuthentication).not.toHaveBeenCalled();
    expect(JSON.parse(request.mock.calls[1]![1]!.body as string).prfOutput).toBe("AQID");
  });

  it("reads the output with one assertion when creation only says enabled", async () => {
    vi.mocked(startRegistration).mockResolvedValueOnce(registration({ enabled: true }));
    vi.mocked(startAuthentication).mockResolvedValueOnce({
      clientExtensionResults: { prf: { results: { first: PRF_OUTPUT } } },
    } as never);
    const { client, request } = fakeClient();

    await registerPasskey(client, "device");

    const options = vi.mocked(startAuthentication).mock.calls[0]![0].optionsJSON;
    expect(options.rpId).toBe("localhost");
    expect(options.allowCredentials).toEqual([{ id: "cred-1", type: "public-key" }]);
    expect(JSON.parse(request.mock.calls[1]![1]!.body as string).prfOutput).toBe("AQID");
  });

  it("gives up without registering when PRF isn't supported", async () => {
    vi.mocked(startRegistration).mockResolvedValueOnce(registration(undefined));
    const { client, request } = fakeClient();

    const error = await registerPasskey(client, "device").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PasskeyUnsupportedError);
    expect((error as PasskeyUnsupportedError).reason).toBe("no-prf");
    expect(startAuthentication).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("reports a claimed-but-missing output as no-prf-output", async () => {
    vi.mocked(startRegistration).mockResolvedValueOnce(registration({ enabled: true }));
    vi.mocked(startAuthentication).mockResolvedValueOnce({ clientExtensionResults: {} } as never);
    const { client, request } = fakeClient();

    const error = await registerPasskey(client, "device").catch((e: unknown) => e);

    expect((error as PasskeyUnsupportedError).reason).toBe("no-prf-output");
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe("loginWithPasskey", () => {
  beforeEach(() => vi.mocked(startAuthentication).mockReset());

  function loginClient(prfSaltByCredentialId: Record<string, string>) {
    const request = vi.fn(async (path: string, _init?: RequestInit): Promise<unknown> =>
      path === "/auth/passkey/options" ? { options: { challenge: "c", rpId: "localhost" }, prfSaltByCredentialId } : { status: "logged_in", unlocked: true },
    );
    return { client: { baseUrl: "", request } as unknown as VaultServiceClient, request };
  }

  it("asks each vault passkey for its PRF output in the same prompt and sends it along", async () => {
    vi.mocked(startAuthentication).mockResolvedValueOnce({ id: "cred-1", clientExtensionResults: { prf: { results: { first: PRF_OUTPUT } } } } as never);
    const { client, request } = loginClient({ "cred-1": "c2FsdA" });

    expect(await loginWithPasskey(client)).toEqual({ status: "logged_in", unlocked: true });

    const options = vi.mocked(startAuthentication).mock.calls[0]![0].optionsJSON as { extensions?: { prf?: { evalByCredential?: Record<string, unknown> } } };
    expect(Object.keys(options.extensions!.prf!.evalByCredential!)).toEqual(["cred-1"]);
    expect(request.mock.calls[1]![0]).toBe("/auth/passkey");
    expect(JSON.parse(request.mock.calls[1]![1]!.body as string).prfOutput).toBe("AQID");
  });

  it("leaves PRF out for login passkeys and logs in without an output", async () => {
    vi.mocked(startAuthentication).mockResolvedValueOnce({ id: "key", clientExtensionResults: {} } as never);
    const { client, request } = loginClient({});

    await loginWithPasskey(client);

    expect(vi.mocked(startAuthentication).mock.calls[0]![0].optionsJSON.extensions).toBeUndefined();
    expect(JSON.parse(request.mock.calls[1]![1]!.body as string).prfOutput).toBeUndefined();
  });
});
