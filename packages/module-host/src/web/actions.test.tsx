// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { ModuleRpcError, problemOf, useRun, type Runner } from "./index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const texts = { 403: "not allowed", 409: (message: string) => (/mail server/.test(message) ? "no mail server" : undefined), other: "something else" };

describe("problemOf", () => {
  it("picks the text by status, by the server's message, else the general one", () => {
    expect(problemOf(new ModuleRpcError(403, "x"), texts)).toBe("not allowed");
    expect(problemOf(new ModuleRpcError(409, "no mail server is configured"), texts)).toBe("no mail server");
    expect(problemOf(new ModuleRpcError(409, "already sent"), texts)).toBe("something else");
    expect(problemOf(new ModuleRpcError(500, "x"), texts)).toBe("something else");
    expect(problemOf(new TypeError("403"), texts)).toBe("something else");
  });
});

describe("useRun", () => {
  it("returns what the action did, or says why it failed until the next one, and refreshes either way", async () => {
    const refresh = vi.fn();
    let runner!: Runner;
    const Page = () => {
      runner = useRun((error) => problemOf(error, texts), refresh);
      return <p>{runner.problem ?? "fine"}</p>;
    };
    const box = document.createElement("div");
    const root = createRoot(box);
    await act(async () => root.render(<Page />));
    const first = runner.run;

    let result: unknown;
    await act(async () => void (result = await runner.run(async () => Promise.reject(new ModuleRpcError(403, "no")))));
    expect(result).toBeUndefined();
    expect(box.textContent).toBe("not allowed");
    await act(async () => void (result = await runner.run(async () => 7)));
    expect(result).toBe(7);
    expect(box.textContent).toBe("fine");
    expect(refresh).toHaveBeenCalledTimes(2);
    await act(async () => void (result = await runner.did(async () => undefined)));
    expect(result).toBe(true);
    await act(async () => void (result = await runner.did(async () => Promise.reject(new Error("no")))));
    expect(result).toBe(false);
    expect(runner.run).toBe(first);
    await act(async () => root.unmount());
  });
});
