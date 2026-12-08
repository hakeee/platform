import { button, byLabel, click, mountWeb, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { activityContract } from "./contract.js";
import { createActivityServer, type Mention } from "./server.js";
import { activityWeb, mentionAt } from "./web.js";

const clientsContract = defineContract({
  id: "clients",
  version: 1,
  pages: {
    comments: { path: "/clients/:id/comments", params: z.object({ id: z.coerce.number() }) },
    feed: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) },
  },
});
const clients = webModule({ contract: clientsContract, requires: [activityContract] });
const clientsWeb = clients.define({
  pages: {
    comments: ({ params }: PageProps<typeof clientsContract.pages.comments>) => (
      <clients.Component of={activityContract.components.Comments} target={`client:${params.id}`} />
    ),
    feed: ({ params }: PageProps<typeof clientsContract.pages.feed>) => (
      <clients.Component of={activityContract.components.ActivityFeed} target={`client:${params.id}`} />
    ),
  },
});

// A module whose events show in the feed.
const docsContract = defineContract({ id: "docs", version: 1, events: { written: z.object({ orgId: z.number(), target: z.string(), title: z.string() }) } });
let emitDoc: ((call: { userId: number; sessionId: string; orgId?: number }, title: string) => Promise<void>) | undefined;
const docs = defineServerModule({
  contract: docsContract,
  implement: (ctx) => {
    emitDoc = (call, title) => ctx.emit(call, "written", { orgId: 1, target: "client:4", title });
    return {};
  },
});

afterEach(unmountWeb);

function setup() {
  const notified: Mention[] = [];
  const t = createTestHost([
    docs,
    createActivityServer({
      access: { client: () => true },
      notify: (_c, m) => void notified.push(m),
      sources: [
        { contract: docsContract, event: "written", target: (p: { target: string }) => p.target, text: (p: { title: string }) => `Dokument: ${p.title}` },
      ],
    }),
  ]);
  const mount = (path: string, userId = 1) => mountWeb(t, { serve: [activityContract], modules: [clientsWeb, activityWeb], path, language: "cs", userId });
  return { ...t, notified, activity: t.host.client(activityContract), mount };
}
const text = () => document.body.textContent ?? "";
/** Types into a textarea with the caret at the end, as a person does. */
const typeAtEnd = (el: HTMLTextAreaElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.setSelectionRange(value.length, value.length);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("mentionAt", () => {
  it("finds the @name being typed at the caret", () => {
    expect(mentionAt("Hi @Ja", 6)).toEqual({ start: 3, query: "Ja" });
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionAt("mail@example", 12)).toBeNull();
    expect(mentionAt("Hi @Jan done", 12)).toBeNull();
  });
});

describe("activity web", () => {
  it("comments with a mention picked while typing, replies and edits", async () => {
    const { mount, notified, activity, as } = setup();
    mount("/clients/4/comments");
    const box = await until(() => byLabel<HTMLTextAreaElement>("Napsat komentář"));
    await typeAtEnd(box, "Prosím @User");
    // The test's people are "User 1" … : user 1 isn't offered (it's them).
    const offered = await until(() => {
      const list = document.querySelector('[aria-label="Koho zmínit"]');
      expect(list).not.toBeNull();
      return list!;
    });
    expect(offered.textContent).not.toContain("@User 1");
    await click(button("@User 2", offered as HTMLElement));
    expect(box.value).toBe("Prosím @User 2 ");
    await typeAtEnd(box, `${box.value}podívej se.`);
    await click(button("Okomentovat"));
    await until(() => expect(text()).toContain("Prosím @User 2 podívej se."));
    expect(notified.map((n) => n.userIds)).toEqual([[2]]);
    expect(document.querySelector("strong")?.textContent).toBe("@User 2");

    await click(button("Odpovědět"));
    await typeAtEnd(byLabel<HTMLTextAreaElement>("Odpověď"), "Hotovo.");
    await click(button("Odpovědět", document.querySelector("ul ul")!));
    await until(() => expect(text()).toContain("Hotovo."));
    const [first, reply] = await activity.queries.comments(as(1, 1), { target: "client:4" });
    expect(reply).toMatchObject({ parentId: first!.id, text: "Hotovo." });

    await click(button("Upravit", document.querySelector(`[data-comment="${first!.id}"]`)!));
    await typeAtEnd(byLabel<HTMLTextAreaElement>("Upravit"), "Upraveno.");
    await click(button("Uložit"));
    await until(() => expect(text()).toContain("· upravenoUpraveno."));
  });

  it("shows the record's history: comments and module events, newest first", async () => {
    const { mount, activity, as } = setup();
    await activity.commands.comment(as(2, 1), { target: "client:4", text: "První lekce." });
    await emitDoc!(as(2, 1), "Plán výcviku");
    mount("/clients/4");
    await until(() => expect(text()).toContain("Dokument: Plán výcviku"));
    const order = Array.from(document.querySelectorAll("ol > li")).map((li) => (li.getAttribute("data-event") ? "event" : "comment"));
    expect(order).toEqual(["event", "comment"]);
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [activityWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
