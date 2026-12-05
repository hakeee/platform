import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchJson, ProblemError } from "./http.js";

function respond(status: number, body: string, contentType = "application/json") {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(status === 204 ? null : body, { status, headers: { "Content-Type": contentType } })));
}

describe("fetchJson", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends JSON and parses the reply", async () => {
    respond(200, '{"id":"r-1"}');
    await expect(fetchJson<{ id: string }>("/api/runs", { method: "POST", json: { name: "r" } })).resolves.toEqual({ id: "r-1" });
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe("/api/runs");
    expect(init?.body).toBe('{"name":"r"}');
    expect((init?.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("resolves undefined for 204", async () => {
    respond(204, "");
    await expect(fetchJson("/api/runs/x", { method: "DELETE" })).resolves.toBeUndefined();
  });

  it("turns problem details into a ProblemError with field errors", async () => {
    respond(
      400,
      JSON.stringify({ title: "Invalid topology", status: 400, errors: [{ path: "$.nodes.a.kind", message: "unknown kind" }] }),
      "application/problem+json",
    );
    const error = await fetchJson("/api/runs").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProblemError);
    const p = error as ProblemError;
    expect(p.message).toBe("Invalid topology");
    expect(p.status).toBe(400);
    expect(p.fieldErrors).toEqual([{ path: "$.nodes.a.kind", message: "unknown kind" }]);
  });

  it("reads ASP.NET's validation dictionary", () => {
    const p = new ProblemError(400, { title: "One or more validation errors occurred.", errors: { Name: ["Required", "Too short"] } });
    expect(p.fieldErrors).toEqual([
      { path: "Name", message: "Required" },
      { path: "Name", message: "Too short" },
    ]);
  });

  it("falls back to the status line for non-JSON errors", async () => {
    respond(502, "", "text/html");
    const error = (await fetchJson("/x").catch((e: unknown) => e)) as ProblemError;
    expect(error.message).toMatch(/^502/);
  });
});
