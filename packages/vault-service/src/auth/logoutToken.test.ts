import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyLogoutToken } from "./logoutToken.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: "jwk" }) as object), kid: "k1", alg: "RS256", use: "sig" };
const NOW = 1_800_000_000_000;

function token(payload: Record<string, unknown>, header: Record<string, unknown> = { alg: "RS256", typ: "JWT", kid: "k1" }): string {
  const enc = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const head = `${enc(header)}.${enc(payload)}`;
  const signature = sign("RSA-SHA256", Buffer.from(head), privateKey).toString("base64url");
  return `${head}.${signature}`;
}

const goodPayload = {
  iss: "https://idp.example.com",
  sub: "user-1",
  aud: "my-client",
  iat: NOW / 1000 - 60,
  exp: NOW / 1000 + 600,
  events: { "http://schemas.openid.net/event/logout": {} },
};

const verify = (t: string) =>
  verifyLogoutToken(t, {
    providers: [{ issuer: "https://idp.example.com/", clientId: "my-client" }],
    jwksFor: async () => ({ keys: [jwk] }),
    now: NOW,
  });

describe("verifyLogoutToken", () => {
  it("accepts a well-formed logout token (issuer compared slash-insensitively)", async () => {
    await expect(verify(token(goodPayload))).resolves.toMatchObject({ sub: "user-1", iss: "https://idp.example.com" });
  });

  it("refuses a tampered payload, wrong audience, expired token, non-logout token and unknown issuer", async () => {
    const signed = token(goodPayload);
    const [head, , signature] = signed.split(".") as [string, string, string];
    const tamperedBody = Buffer.from(JSON.stringify({ ...goodPayload, sub: "someone-else" })).toString("base64url");
    await expect(verify(`${head}.${tamperedBody}.${signature}`)).rejects.toThrow(/bad signature/);
    await expect(verify(token({ ...goodPayload, aud: "other-client" }))).rejects.toThrow(/audience/);
    await expect(verify(token({ ...goodPayload, exp: NOW / 1000 - 10 }))).rejects.toThrow(/expired/);
    await expect(verify(token({ ...goodPayload, events: {} }))).rejects.toThrow(/logout event/);
    await expect(verify(token({ ...goodPayload, iss: "https://evil.example.com" }))).rejects.toThrow(/unknown issuer/);
    await expect(verify(token(goodPayload, { alg: "none", typ: "JWT" }))).rejects.toThrow(/unsupported alg/);
    await expect(verify("not-a-jwt")).rejects.toThrow(/not a JWT/);
    // Sid-only tokens (no sub) are spec-valid: the session id identifies the login.
    const { sub: _drop, ...sidOnlyPayload } = goodPayload;
    await expect(verify(token({ ...sidOnlyPayload, sid: "session-42" }))).resolves.toMatchObject({ sid: "session-42" });
    await expect(verify(token(sidOnlyPayload))).rejects.toThrow(/no subject/);
  });
});
