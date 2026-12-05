import { describe, expect, it } from "vitest";
import { productionProblems } from "./index.js";

const hex = "ab".repeat(32);
const single = {
  SESSION_SECRET: hex,
  MFA_KEY: hex,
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

  it("refuses http origins, insecure cookies and a missing or blanket TRUST_PROXY", () => {
    expect(productionProblems({ ...single, WEB_ORIGIN: "https://a.cz,http://b.cz" })).toEqual(["WEB_ORIGIN must be https only, not http://b.cz"]);
    expect(productionProblems({ ...single, COOKIE_SECURE: "false" })).toHaveLength(1);
    expect(productionProblems({ ...single, TRUST_PROXY: undefined })[0]).toMatch(/^TRUST_PROXY must be set/);
    expect(productionProblems({ ...single, TRUST_PROXY: "true" })[0]).toMatch(/not true/);
    expect(productionProblems({ ...single, TRUST_PROXY: "172.16.0.0/12" })).toEqual([]);
  });

  it("refuses incomplete OIDC, no role gate, no MFA check and linking by email", () => {
    expect(productionProblems({ ...oidc, OIDC_CLIENT_ID: "" })).toEqual(["OIDC_CLIENT_ID must be set for AUTH_MODE=oidc"]);
    expect(productionProblems({ ...oidc, OIDC_REDIRECT_URL: "http://x/auth/oidc/callback" })).toEqual(["OIDC_REDIRECT_URL must be https"]);
    const gaps = productionProblems({
      ...oidc,
      OIDC_ROLES_CLAIM: undefined,
      IAM_OIDC_ROLE_MAP: undefined,
      OIDC_REQUIRE_MFA: undefined,
      OIDC_LINK_BY_EMAIL: "true",
    });
    expect(gaps.map((p) => p.split(" ")[0])).toEqual(["OIDC_ROLES_CLAIM", "IAM_OIDC_ROLE_MAP", "OIDC_REQUIRE_MFA", "OIDC_LINK_BY_EMAIL"]);
  });
});
