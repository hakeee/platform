import { createPublicKey, verify as cryptoVerify, constants } from "node:crypto";

export interface LogoutTokenClaims {
  iss: string;
  /** Absent on sid-only tokens (the spec allows either identifier). */
  sub?: string;
  aud: string[];
  iat: number;
  exp: number;
  sid?: string;
}

export interface LogoutTokenProvider {
  /** The issuer URL as configured (compared trailing-slash-insensitively). */
  issuer: string;
  clientId: string;
}

const LOGOUT_EVENT = "http://schemas.openid.net/event/logout";
const normalizeIssuer = (issuer: string) => issuer.replace(/\/+$/, "");

function decodePart(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
}

/**
 * Verifies an OIDC back-channel logout token against the configured providers:
 * signature (RS256/ES256 against the issuer's JWKS), issuer, audience, expiry,
 * and the logout event claim. The token's claims are only trusted once the
 * signature checks out. Throws `Error` with a readable reason on any failure —
 * callers answer 400 `invalid_logout_token` and end nothing.
 */
export async function verifyLogoutToken(
  token: string,
  options: {
    providers: readonly LogoutTokenProvider[];
    jwksFor(issuer: string): Promise<unknown>;
    now?: number;
  },
): Promise<LogoutTokenClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("not a JWT");
  const [head, body, signature] = parts as [string, string, string];
  let header: Record<string, unknown>, payload: Record<string, unknown>;
  try {
    header = decodePart(head);
    payload = decodePart(body);
  } catch {
    throw new Error("undecodable token");
  }
  const alg = header.alg;
  if (alg !== "RS256" && alg !== "ES256") throw new Error(`unsupported alg ${String(alg)}`);
  const iss = typeof payload.iss === "string" ? payload.iss : undefined;
  const provider = iss ? options.providers.find((p) => normalizeIssuer(p.issuer) === normalizeIssuer(iss)) : undefined;
  if (!iss || !provider) throw new Error("unknown issuer");
  const aud = Array.isArray(payload.aud) ? payload.aud.map(String) : typeof payload.aud === "string" ? [payload.aud] : [];
  if (!aud.includes(provider.clientId)) throw new Error("wrong audience");
  const now = options.now ?? Date.now();
  if (typeof payload.exp !== "number" || payload.exp * 1000 <= now) throw new Error("expired");
  const events = payload.events as Record<string, unknown> | undefined;
  if (!events || !(LOGOUT_EVENT in events)) throw new Error("not a logout event");
  if (typeof payload.sub !== "string" && typeof payload.sid !== "string") throw new Error("no subject");

  const jwks = (await options.jwksFor(iss)) as { keys?: Array<Record<string, unknown>> };
  const kid = typeof header.kid === "string" ? header.kid : undefined;
  const jwk = jwks.keys?.find((k) => k.kid === kid) ?? (kid === undefined && jwks.keys?.length === 1 ? jwks.keys[0] : undefined);
  if (!jwk) throw new Error("no signing key for this token");
  const key = createPublicKey({ key: jwk as never, format: "jwk" });
  const signingInput = Buffer.from(`${head}.${body}`);
  const ok =
    alg === "RS256"
      ? cryptoVerify("RSA-SHA256", signingInput, { key, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(signature, "base64url"))
      : cryptoVerify("SHA256", signingInput, { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
  if (!ok) throw new Error("bad signature");

  return {
    iss,
    ...(typeof payload.sub === "string" ? { sub: payload.sub } : {}),
    aud,
    iat: typeof payload.iat === "number" ? payload.iat : 0,
    exp: payload.exp,
    ...(typeof payload.sid === "string" ? { sid: payload.sid } : {}),
  };
}
