import { describe, expect, it } from "vitest";
import type { PageRef } from "../contract.js";
import { buildHref, compileRoute, matchRoute } from "./router.js";

const page = (path: string) => ({ contractId: "t", name: "p", path }) as unknown as PageRef;

describe("query string params", () => {
  it("puts params the path doesn't name in the query string, leaving out unset ones", () => {
    expect(buildHref(page("/traces/:id"), { id: "a b", q: "service=demo duration>250", last: "15m", empty: "", gone: undefined })).toBe(
      "/traces/a%20b?q=service%3Ddemo+duration%3E250&last=15m",
    );
    expect(buildHref(page("/search"), {})).toBe("/search");
  });

  it("reads them back next to the path's, the path winning", () => {
    const routes = [compileRoute(page("/traces/:id"))];
    expect(matchRoute(routes, "/traces/a%20b?q=service%3Ddemo+duration%3E250&id=other#top")?.raw).toEqual({ id: "a b", q: "service=demo duration>250" });
    expect(matchRoute(routes, "/traces/x?a=1?b")?.raw).toEqual({ id: "x", a: "1?b" });
    expect(matchRoute(routes, "/search?id=1")).toBeUndefined();
  });
});
