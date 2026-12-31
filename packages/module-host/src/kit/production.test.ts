import { describe, expect, it } from "vitest";
import { mustPassProductionProblems, productionProblems } from "./index.js";

const single = {
  SESSION_SECRET: "0123456789abcdef".repeat(4),
  MFA_KEY: "fedcba9876543210".repeat(4),
  IAM_ROOT_EMAIL: "root@example.cz",
  AUTH_MODE: "single",
  WEB_ORIGIN: "https://hodypes.example.cz",
  TRUST_PROXY: "1",
};
const oidc = {
  ...single,
  AUTH_MODE: "oidc",
  MFA_KEY: undefined,
  OIDC_ISSUER_URL: "https://id.example.cz",
  OIDC_CLIENT_ID: "123",
  OIDC_CLIENT_SECRET: "client-secret",
  OIDC_REDIRECT_URL: "https://hodypes.example.cz/auth/oidc/callback",
  OIDC_ROLES_CLAIM: "urn:zitadel:iam:org:project:1:roles",
  IAM_OIDC_ROLE_MAP: '{"admin":"admin"}',
  OIDC_REQUIRE_MFA: "true",
};

describe("productionProblems", () => {
  it("passes a complete single-mode and OIDC setup", () => {
    expect(productionProblems(single)).toEqual([]);
    expect(productionProblems(oidc)).toEqual([]);
  });

  it("refuses missing secrets and root email", () => {
    const problems = productionProblems({ ...single, SESSION_SECRET: "short", MFA_KEY: undefined, IAM_ROOT_EMAIL: "" });
    expect(problems.map((p) => p.split(" ")[0])).toEqual(["SESSION_SECRET", "IAM_ROOT_EMAIL", "MFA_KEY"]);
  });

  it("refuses AUTH_MODE=none and optional two-step login", () => {
    expect(productionProblems({ ...single, AUTH_MODE: "none" })).toEqual(["AUTH_MODE must be single or oidc, not none"]);
    expect(productionProblems({ ...single, MFA_REQUIRED: "off" })).toHaveLength(1);
  });

  it("lets an app leave two-step login to each person", () => {
    expect(productionProblems({ ...single, MFA_REQUIRED: "off" }, { mfaOptional: true })).toEqual([]);
    expect(productionProblems({ ...single, MFA_REQUIRED: "all" }, { mfaOptional: true })).toEqual([]);
    expect(productionProblems({ ...single, MFA_REQUIRED: "of" }, { mfaOptional: true })).toEqual(["MFA_REQUIRED must be all or off, not of"]);
  });

  it("refuses http origins, insecure cookies and a missing or blanket TRUST_PROXY", () => {
    expect(productionProblems({ ...single, WEB_ORIGIN: "https://a.cz,http://b.cz" })).toEqual(["WEB_ORIGIN must be https only, not http://b.cz"]);
    expect(productionProblems({ ...single, COOKIE_SECURE: "false" })).toHaveLength(1);
    expect(productionProblems({ ...single, TRUST_PROXY: undefined })[0]).toMatch(/^TRUST_PROXY must be set/);
    expect(productionProblems({ ...single, TRUST_PROXY: "true" })[0]).toMatch(/not true/);
    expect(productionProblems({ ...single, TRUST_PROXY: "172.16.0.0/12" })).toEqual([]);
    expect(productionProblems({ ...single, COOKIE_SECURE: "0" })).toHaveLength(1);
    expect(productionProblems({ ...single, TRUST_PROXY: "*" })[0]).toMatch(/trust every address/);
    expect(productionProblems({ ...single, TRUST_PROXY: "0.0.0.0/0" })[0]).toMatch(/trust every address/);
    expect(productionProblems({ ...single, TRUST_PROXY: "99" })[0]).toMatch(/implausibly large/);
  });

  it("refuses incomplete OIDC, no role gate, no MFA check and linking by email", () => {
    expect(productionProblems({ ...oidc, OIDC_CLIENT_ID: "" })).toEqual(["OIDC_CLIENT_ID must be set for AUTH_MODE=oidc"]);
    expect(productionProblems({ ...oidc, OIDC_REDIRECT_URL: "http://x/auth/oidc/callback" })).toEqual(["OIDC_REDIRECT_URL must be https"]);
    const gaps = productionProblems({
      ...oidc,
      OIDC_CLIENT_SECRET: undefined,
      OIDC_ROLES_CLAIM: undefined,
      IAM_OIDC_ROLE_MAP: undefined,
      OIDC_REQUIRE_MFA: undefined,
      OIDC_LINK_BY_EMAIL: "true",
    });
    expect(productionProblems({ ...oidc, OIDC_ISSUER_URL: "http://id.example.cz" })).toEqual([
      "OIDC_ISSUER_URL must be https: discovery/JWKS over plaintext lets a MITM mint tokens",
    ]);
    expect(gaps.map((p) => p.split(" ")[0])).toEqual(["OIDC_CLIENT_SECRET", "OIDC_ROLES_CLAIM", "IAM_OIDC_ROLE_MAP", "OIDC_REQUIRE_MFA", "OIDC_LINK_BY_EMAIL"]);
  });

  it("refuses reused and repeated-byte secrets", () => {
    expect(productionProblems({ ...single, MFA_KEY: single.SESSION_SECRET })).toEqual([
      "SESSION_SECRET and MFA_KEY must be different secrets: one leak must not unwrap both",
    ]);
    expect(productionProblems({ ...single, SESSION_SECRET: "ab".repeat(32) })).toEqual(["SESSION_SECRET looks like a repeated byte, not a generated secret"]);
  });

  it("mustPassProductionProblems throws with the list, and passes clean config", () => {
    expect(() => mustPassProductionProblems(single)).not.toThrow();
    expect(() => mustPassProductionProblems({ ...single, SESSION_SECRET: "short" })).toThrow(/refusing to start in production/);
    expect(() => mustPassProductionProblems({ ...single, SESSION_SECRET: "short" })).toThrow(/SESSION_SECRET must be 32 bytes/);
  });
});

describe("assertProductionConfig (constructed config)", () => {
  const good = {
    authMode: "single",
    signup: "closed",
    mfaConfigured: true,
    authorizePresent: true,
    webOrigins: ["https://app.example.cz"],
    liveOrigins: ["https://app.example.cz"],
    sessionCookieSecure: true,
  };

  it("passes a complete single-mode wiring, and the throw variant names problems", async () => {
    const { assertProductionConfig, productionConfigProblems } = await import("./index.js");
    expect(productionConfigProblems(good)).toEqual([]);
    expect(() => assertProductionConfig(good)).not.toThrow();
    expect(() => assertProductionConfig({ ...good, authMode: "none" })).toThrow(/no login at all/);
    expect(() => assertProductionConfig({ ...good, signup: "open" })).toThrow(/signup must be 'closed'/);
    expect(() => assertProductionConfig({ ...good, signup: "open", allowOpenSignup: true })).not.toThrow();
  });

  it("catches the cross-factory holes env checks cannot see", async () => {
    const { productionConfigProblems } = await import("./index.js");
    expect(productionConfigProblems({ ...good, mfaConfigured: false })).toEqual(["single mode without an mfa config: password-only login"]);
    expect(productionConfigProblems({ ...good, authorizePresent: false })).toEqual(["no authorize wired: every operation allowed for any logged-in caller"]);
    expect(productionConfigProblems({ ...good, authMode: "oidc", mfaConfigured: undefined, oidcRequireMfa: true, linkByEmail: false })).toEqual([]);
    expect(productionConfigProblems({ ...good, authMode: "oidc", oidcRequireMfa: true })).toContain(
      "linkByEmail is unset (defaults to linking by verified email) - set it explicitly",
    );
    expect(productionConfigProblems({ ...good, webOrigins: ["http://app.example.cz"] })).toEqual(["web origin must be https: http://app.example.cz"]);
    expect(productionConfigProblems({ ...good, liveOrigins: undefined })).toEqual(["live sockets need origins (or live: false)"]);
    expect(productionConfigProblems({ ...good, liveOrigins: false })).toEqual([]);
  });
});
