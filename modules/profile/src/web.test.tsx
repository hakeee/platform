import { byLabel, mountWeb, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { webModule } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { profileContract } from "./contract.js";
import { createProfileServer } from "./server.js";
import { ProfileLanguage, profileWeb } from "./web.js";

// An app's settings page with the picker, following the person's language as an app would.
const followed: string[] = [];
const settingsContract = defineContract({ id: "settings", version: 1, pages: { settings: { path: "/settings", params: z.object({}) } } });
const settings = webModule({ contract: settingsContract, requires: [profileContract] });
const settingsWeb = settings.define({
  pages: {
    settings: () => (
      <>
        <ProfileLanguage onLanguage={(l) => void followed.push(l)} />
        <settings.Component of={profileContract.components.LanguagePicker} />
      </>
    ),
  },
});

afterEach(unmountWeb);

describe("profile web", () => {
  it("saves the picked language, and the app follows it", async () => {
    followed.length = 0;
    const t = createTestHost([createProfileServer({ languages: ["en", "cs"] })]);
    const web = mountWeb(t, { serve: [profileContract], modules: [settingsWeb, profileWeb], path: "/settings", language: "en", userId: 2 });
    const select = await until(() => {
      const s = byLabel("Language") as HTMLSelectElement;
      if (s.disabled) throw new Error("still loading");
      return s;
    });
    expect([...select.options].map((o) => o.value)).toEqual(["en", "cs"]);
    expect(followed).toEqual([]);
    await act(async () => {
      select.value = "cs";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await until(async () => expect((await t.host.client(profileContract).queries.mine(t.as(2, 1), {})).language).toBe("cs"));
    // The `changed` event reaches the person's tabs (refresh stands in for it), and the app follows.
    await web.refresh();
    await until(() => expect(followed).toEqual(["cs"]));
  });
});
