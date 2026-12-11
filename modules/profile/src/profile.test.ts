import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { profileContract } from "./contract.js";
import { createProfileServer } from "./server.js";

function setup() {
  const t = createTestHost([createProfileServer({ languages: ["en", "cs"] })]);
  return { ...t, profile: t.host.client(profileContract) };
}

describe("profile", () => {
  it("keeps each person's language, the same in every org", async () => {
    const { profile, as } = setup();
    expect(await profile.queries.mine(as(3, 1), {})).toEqual({ language: null, languages: ["en", "cs"] });
    await profile.commands.save(as(3, 1), { language: "cs" });
    expect((await profile.queries.mine(as(3, 2), {})).language).toBe("cs");
    // Writing to people: their choice, else the app's default.
    expect(await profile.queries.languages(as(1, 1), { userIds: [3, 4, 3] })).toEqual([
      { userId: 3, language: "cs" },
      { userId: 4, language: "en" },
    ]);
    // Back to the default.
    await profile.commands.save(as(3, 1), { language: null });
    expect((await profile.queries.mine(as(3, 1), {})).language).toBeNull();
  });

  it("refuses a language the app doesn't have", async () => {
    const { profile, as } = setup();
    await expect(profile.commands.save(as(3, 1), { language: "de" })).rejects.toThrow(/no language "de"/);
  });
});
