import { describe, expect, it } from "vitest";
import { defaultOrgOf, json, parseRef, refOf, resolveOptions } from "./index.js";

describe("module kit", () => {
  it("scopes by org, parses refs and JSON defensively", () => {
    expect(defaultOrgOf({ userId: 1, sessionId: "s" })).toBe(0);
    expect(defaultOrgOf({ userId: 1, sessionId: "s", orgId: 3 })).toBe(3);
    expect(resolveOptions({ orgOf: () => 5 }).orgOf({ userId: 1, sessionId: "s" })).toBe(5);
    expect(parseRef(refOf("client", 4))).toEqual({ type: "client", id: "4" });
    expect(parseRef("planning:12:2026-11-30")).toEqual({ type: "planning", id: "12:2026-11-30" });
    expect(parseRef("nope")).toBeNull();
    expect(json("[1", [])).toEqual([]);
  });
});
