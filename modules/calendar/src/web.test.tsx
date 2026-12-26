import { button, byLabel, click, mountWeb, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import Fastify from "fastify";
import { act } from "react";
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
      <courses.Component
        of={calendarContract.components.CalendarFeeds}
        name={`Kurz ${params.id}`}
        parts={[{ source: "sessions", picks: { course: [String(params.id)] } }]}
      />
    ),
  },
});

afterEach(unmountWeb);

async function setup(path: string) {
  const t = createTestHost([
    createCalendarServer({
      timeZoneOf: () => "Europe/Prague",
      now: () => Date.UTC(2026, 10, 30),
      sources: {
        sessions: {
          label: { en: "Sessions", cs: "Hodiny" },
          fields: {
            who: { label: "Kdo", all: "Všichni", initial: ["me"], choices: () => [{ value: "me", label: "Já" }] },
            course: {
              label: "Kurz",
              all: "Všechny kurzy",
              choices: () => [
                { value: "7", label: "Štěňata" },
                { value: "9", label: "Loňský", archived: true },
              ],
            },
          },
          details: { trainer: { label: "Trenér", initial: true }, notes: { label: "Poznámky" } },
          events: (_o, picks, _orgId, details) => [
            {
              uid: "a@test",
              date: "2026-12-01",
              time: "18:00",
              durationMinutes: 60,
              summary: "Agility",
              description: [details.has("trainer") && "Učí Petr", details.has("notes") && "Vzít pamlsky"].filter(Boolean).join("\n"),
              url: "https://app.example/a",
            },
            ...(picks.who ? [] : [{ uid: "b@test", date: "2026-12-02", time: "18:00", durationMinutes: 60, summary: "Cizí hodina" }]),
          ],
        },
        holidays: { label: "Svátky", events: () => [{ uid: "h@test", date: "2026-12-24", allDay: true, summary: "Zavřeno" }] },
      },
    }),
  ]);
  const app = Fastify();
  await app.register(t.host.publicRoutes, { prefix: "/p" });
  const web = mountWeb(t, { serve: [calendarContract], modules: [coursesWeb, calendarWeb], path, language: "cs", userId: 2 });
  return { ...t, app, web, calendar: t.host.client(calendarContract) };
}

const select = (element: HTMLSelectElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
const text = () => document.body.textContent ?? "";
const shownLink = () => byLabel<HTMLInputElement>("Kopírovat").value;

describe("calendar subscriptions page", () => {
  it("arranges a link, shows its address once, changes it and stops it", async () => {
    const { app, web, calendar, as } = await setup("/calendar/subscriptions");
    await until(() => expect(text()).toContain("Zatím žádné odběry."));
    await click(button("Sestavit odkaz"));
    // It starts with the source's own picks, is named after them, and says what's in it.
    await until(() => expect(byLabel<HTMLInputElement>("Název").value).toBe("Hodiny: Já"));
    await until(() => expect(text()).toContain("1 událost"));
    expect(text()).not.toContain("Loňský");

    // What each event says is theirs to choose, and shown as it will read.
    expect(text()).toContain("Učí Petr");
    expect(text()).not.toContain("Vzít pamlsky");
    expect(document.querySelector('a[href="https://app.example/a"]')).not.toBeNull();
    await click(button("Poznámky"));
    await click(button("Trenér"));
    await until(() => expect(text()).toContain("Vzít pamlsky"));
    await until(() => expect(text()).not.toContain("Učí Petr"));

    await click(button("Já"));
    await until(() => expect(text()).toContain("Cizí hodina"));
    expect(byLabel<HTMLInputElement>("Název").value).toBe("Hodiny: Všichni");
    await click(button("Štěňata"));
    await click(button("+ Přidat do odkazu ještě něco"));
    const second = document.querySelectorAll("fieldset")[1]!;
    await select(second.querySelector("select")!, "holidays");
    await until(() => expect(text()).toContain("3 události"));
    await type(byLabel<HTMLInputElement>("Název"), "Štěňata a svátky");
    await click(button("Vytvořit odkaz k odběru"));

    await until(() => expect(text()).toContain("Váš nový odkaz k odběru"));
    const url = shownLink();
    expect(url).toMatch(/^http:\/\/localhost\/p\/calendar\/[\w-]+\.ics$/);
    expect(document.querySelector<HTMLAnchorElement>('a[href^="webcal:"]')!.href).toBe(url.replace("http:", "webcal:"));
    const ics = await app.inject(new URL(url).pathname);
    expect(ics.body).toContain("X-WR-CALNAME:Štěňata a svátky");
    expect(ics.body).toContain("SUMMARY:Zavřeno");
    await until(() => expect(text()).toContain("Hodiny: Štěňata + Svátky"));

    await click(button("Hotovo"));
    expect(text()).not.toContain("Váš nový odkaz");
    web.remount();
    await until(() => expect(text()).toContain("Naposledy staženo"));
    expect(text()).not.toContain(new URL(url).pathname);

    const [feed] = await calendar.queries.mine(as(2, 1), {});
    expect(feed!.parts).toEqual([
      { source: "sessions", picks: { course: ["7"] }, details: ["notes"] },
      { source: "holidays", picks: {} },
    ]);
    const row = () => document.querySelector(`[data-feed="${feed!.id}"]`)!;
    await click(button("Změnit", row()));
    await click(button("Vyřadit", document.querySelectorAll("fieldset")[1]!));
    await click(button("Uložit", row()));
    await until(() => expect(text()).toContain("Uloženo."));
    expect((await app.inject(new URL(url).pathname)).body).not.toContain("SUMMARY:Zavřeno");

    await click(button("Nová adresa", row()));
    await click(button("Vytvořit novou adresu"));
    await until(() => expect(text()).toContain("Váš nový odkaz k odběru"));
    expect(shownLink()).not.toBe(url);
    expect((await app.inject(new URL(url).pathname)).statusCode).toBe(404);

    await click(button("Zrušit", row()));
    expect(text()).toContain("Zrušit Štěňata a svátky?");
    await click(button("Zrušit odběr"));
    await until(() => expect(text()).toContain("Zatím žádné odběry."));
  });
});

describe("CalendarFeeds", () => {
  it("subscribes to one record and lists only the links with it", async () => {
    const { calendar, as } = await setup("/courses/7");
    await calendar.commands.create(as(2, 1), { name: "Můj rozvrh", parts: [{ source: "sessions", picks: { who: ["me"] } }] });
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
