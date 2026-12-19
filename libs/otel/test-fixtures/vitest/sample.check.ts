import { describe, expect, it } from "vitest";

let tries = 0;

describe("sums", () => {
  it("adds", () => expect(1 + 1).toBe(2));
  it("compares objects", () => expect({ total: 3, currency: "CZK" }).toEqual({ total: 4, currency: "CZK" }));
  it("takes its time", async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
  });
  it("passes on the second try", { retry: 1 }, () => {
    tries++;
    expect(tries).toBe(2);
  });
  it.skip("isn't written yet", () => {});
});
