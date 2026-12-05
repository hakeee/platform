import { button, byLabel, click, mountWeb, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { calendarContract } from "./contract.js";
import { createCalendarServer } from "./server.js";
import { calendarWeb } from "./web.js";

// An app's course page offering a subscription to that course.
const coursesContract = defineContract({ id: "courses", version: 1, pages: { detail: { path: "/courses/:id", params: z.object({ id: z.coerce.number() }) } } });
const courses = webModule({ contract: coursesContract, requires: [calendarContract] });
const coursesWeb = courses.define({
  pages: {
    detail: ({ params }: PageProps<typeof coursesContract.pages.detail>) => (
      <courses.Component of={calendarContract.components.CalendarFeeds} kind="course" param={String(params.id)} />
    ),
  },
});

afterEach(unmountWeb);

async function setup(path: string) {
  const t = createTestHost([
    createCalendarServer({
      timeZoneOf: () => "Europe/Prague",
      kinds: {
        mine: {
          label: "Můj rozvrh",
          name: () => "Můj rozvrh",
          events: () => [{ uid: "a@test", date: "2026-12-01", time: "18:00", durationMinutes: 60, summary: "Agility" }],
        },
        all: { label: "Celý klub", name: () => "Celý klub", events: () => [] },
        course: { label: "Kurz", needsParam: true, allowed: (_o, param) => param === "7", name: (_o, p) => `Kurz ${p}`, events: () => [] },
      },
    }),
  ]);
  const app = Fastify();
  await app.register(t.host.publicRoutes, { prefix: "/p" });
  const web = mountWeb(t, { serve: [calendarContract], modules: [coursesWeb, calendarWeb], path, language: "cs", userId: 2 });
  return { ...t, app, web, calendar: t.host.client(calendarContract) };
}

const text = () => document.body.textContent ?? "";
const shownLink = () => byLabel<HTMLInputElement>("Kopírovat").value;

describe("calendar subscriptions page", () => {
  it("creates a feed of the chosen kind, shows its working link once, and revokes it", async () => {
    const { app, web, calendar, as } = await setup("/calendar/subscriptions");
    await until(() => expect(text()).toContain("Zatím žádné odběry."));
    // Kinds needing a choice aren't offered here.
    expect(Array.from(document.querySelectorAll("option")).map((o) => o.textContent)).toEqual(["Můj rozvrh", "Celý klub"]);

    await click(button("Vytvořit odkaz k odběru"));
    await until(() => expect(text()).toContain("Váš nový odkaz k odběru"));
    const url = shownLink();
    expect(url).toMatch(/^http:\/\/localhost\/p\/calendar\/[\w-]+\.ics$/);
    expect(document.querySelector<HTMLAnchorElement>('a[href^="webcal:"]')!.href).toBe(url.replace("http:", "webcal:"));
    const ics = await app.inject(new URL(url).pathname);
    expect(ics.body).toContain("SUMMARY:Agility");
    await until(() => expect(text()).toContain("Můj rozvrh"));

    await click(button("Hotovo"));
    expect(text()).not.toContain("Váš nový odkaz");
    web.remount();
    await until(() => expect(text()).toContain("Naposledy staženo"));
    expect(text()).not.toContain(new URL(url).pathname);

    const [feed] = await calendar.queries.mine(as(2, 1), {});
    await click(button("Zrušit", document.querySelector(`[data-feed="${feed!.id}"]`)!));
    expect(text()).toContain("Zrušit Můj rozvrh?");
    await click(button("Zrušit odběr"));
    await until(() => expect(text()).toContain("Zatím žádné odběry."));
    expect((await app.inject(new URL(url).pathname)).statusCode).toBe(404);
  });
});

describe("CalendarFeeds", () => {
  it("subscribes to one record and lists only its feeds", async () => {
    const { calendar, as } = await setup("/courses/7");
    await calendar.commands.create(as(2, 1), { kind: "mine" });
    await until(() => expect(text()).toContain("Odběr do kalendáře"));
    await click(button("Vytvořit odkaz k odběru"));
    await until(() => expect(text()).toContain("Kurz 7"));
    expect(shownLink()).toContain("/p/calendar/");
    expect(text()).not.toContain("Můj rozvrh");
  });

  it("explains a record the user may not subscribe to", async () => {
    await setup("/courses/8");
    await until(() => expect(text()).toContain("Odběr do kalendáře"));
    await click(button("Vytvořit odkaz k odběru"));
    await until(() => expect(text()).toContain("Tohle odebírat nemůžete."));
  });

  it("is translated completely, and says when the app has no public URL", () => {
    const host = createWebHost({ modules: [calendarWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
    expect(host.publicUrl("/calendar/x.ics")).toBeUndefined();
    expect(createWebHost({ modules: [], baseUrl: "/m", history: memoryHistory("/"), publicUrl: "https://app.example/p/" }).publicUrl("/calendar/x.ics")).toBe(
      "https://app.example/p/calendar/x.ics",
    );
  });
});
