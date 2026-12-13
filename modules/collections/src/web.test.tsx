import { button, click, mountWeb, type, unmountWeb, until } from "@hakeee/testing/web";
import { createTestHost } from "@hakeee/testing";
import { afterEach, describe, expect, it } from "vitest";
import { collectionsContract } from "./contract.js";
import { createCollectionsServer } from "./server.js";
import { collectionsWeb } from "./web.js";

afterEach(unmountWeb);
const shows = (s: string) => until(() => (document.body.textContent?.includes(s) ? true : Promise.reject(new Error(`no "${s}"`))));

describe("collections web", () => {
  it("lists the person's collections, adds entries with the collection's own fields, and shows them", async () => {
    const t = createTestHost([createCollectionsServer()]);
    t.unlock(1);
    const c = t.host.client(collectionsContract);
    const log = await c.commands.create(t.as(1, 1), {
      name: "Climbing log",
      fields: [
        { key: "route", label: "Route", kind: "text", required: true },
        { key: "grade", label: "Grade", kind: "choice", choices: ["5a", "6a"] },
      ],
    });
    const web = mountWeb(t, { serve: [collectionsContract], modules: [collectionsWeb], path: "/collections" });
    await shows("Climbing log");
    expect(document.body.textContent).toContain("0 entries");
    expect(button("Create").disabled).toBe(true);

    web.open(`/collections/${log.id}`);
    await until(() => button("Add"));
    await click(button("Add"));
    await shows("Required");
    // The label reads "Route (required)": the form's first field.
    await type(document.querySelector('form[aria-label="Climbing log"] input')!, "Black Slab");
    await click(button("Add"));
    await until(() => (document.querySelector("tbody")?.textContent?.includes("Black Slab") ? true : Promise.reject(new Error("not listed"))));
    expect(document.body.textContent).toContain("1 entry");
    expect((await c.queries.entries(t.as(1, 1), { collectionId: log.id }))[0]!.values).toEqual({ route: "Black Slab" });
  });

  it("asks for the vault before showing or adding entries", async () => {
    const t = createTestHost([createCollectionsServer()]);
    t.unlock(1);
    const log = await t.host
      .client(collectionsContract)
      .commands.create(t.as(1, 1), { name: "Books", fields: [{ key: "title", label: "Title", kind: "text" }] });
    t.lock(1);
    mountWeb(t, { serve: [collectionsContract], modules: [collectionsWeb], path: `/collections/${log.id}`, unlocked: false });
    await shows("Unlock your vault to see and add entries.");
    expect(document.querySelector("table")).toBeNull();
  });
});
