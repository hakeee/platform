import { button, byLabel, click, mountWeb, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { addDays, startOfWeek, todayIso } from "@hakeee/ui";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { bookingsContract } from "./contract.js";
import { createBookingsServer } from "./server.js";
import { bookingsWeb } from "./web.js";

// An app's client page with the client's bookings on it.
const clientsContract = defineContract({ id: "clients", version: 1, pages: { detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } } });
const clients = webModule({ contract: clientsContract, requires: [bookingsContract] });
const clientsWeb = clients.define({
  pages: {
    detail: ({ params }: PageProps<typeof clientsContract.pages.detail>) => (
      <clients.Component of={bookingsContract.components.RecordBookings} about={`client:${params.id}`} defaultTitle="Soukromá lekce" />
    ),
  },
});

// User 1 manages resources and bookings; user 3 doesn't.
const access = (caller: { userId: number }, action: string) => !action.startsWith("bookings:manage") || caller.userId === 1;
const authorize = async (caller: { userId: number }, action: string) => access(caller, action);
const nextMonday = addDays(startOfWeek(todayIso()), 7);

afterEach(unmountWeb);

function setup() {
  const t = createTestHost([createBookingsServer({ access: { client: () => true } })], { authorize: authorize as never });
  const bookings = t.host.client(bookingsContract);
  const mount = (path: string, userId = 1) =>
    mountWeb(t, { serve: [bookingsContract], modules: [clientsWeb, bookingsWeb], path, language: "cs", userId, access });
  return { ...t, bookings, mount };
}
const text = () => document.body.textContent ?? "";

describe("bookings web", () => {
  it("adds a resource for managers and shows the list read-only to others", async () => {
    const { mount, bookings, as } = setup();
    mount("/bookings/resources");
    await click(await until(() => button("Přidat zdroj")));
    await type(byLabel("Název"), "Velký sál");
    await type(byLabel("Druh"), "sál");
    await click(button("Uložit"));
    await until(() => expect(text()).toContain("Velký sál"));
    expect(text()).toContain("po út st čt pá 08:00–20:00");
    expect(await bookings.queries.resources(as(1, 1), {})).toMatchObject([{ name: "Velký sál", kind: "sál", capacity: 1 }]);
    unmountWeb();

    mount("/bookings/resources", 3);
    await until(() => expect(text()).toContain("Velký sál"));
    expect(text()).toContain("Zdroje mohou měnit jen lidé s oprávněním je spravovat.");
    expect(() => button("Přidat zdroj")).toThrow();
  });

  it("books for a record from its page, at a free time", async () => {
    const { mount, bookings, as } = setup();
    const hall = await bookings.commands.saveResource(as(1, 1), { name: "Sál", open: { from: "09:00", to: "12:00", days: [0, 1, 2, 3, 4, 5, 6] } });
    await bookings.commands.book(as(1, 1), { resourceId: hall.id, date: nextMonday, time: "09:00", durationMinutes: 60, title: "Obsazeno ráno" });
    mount("/clients/4", 3);
    await until(() => expect(text()).toContain("Žádné rezervace."));
    await click(button("Rezervovat"));
    expect(byLabel<HTMLInputElement>("Co").value).toBe("Soukromá lekce");
    const date = byLabel<HTMLInputElement>("Datum");
    await type(date, nextMonday);
    // 09:00 is taken that day: the free times start at 10:00.
    const free = await until(() => {
      const list = document.querySelector('[aria-label="Ten den volno"]')!;
      expect(list.textContent).toBe("10:0010:3011:00");
      return list;
    });
    await click(button("10:30", free as HTMLElement));
    await click(button("Rezervovat", document.querySelector("form")!));
    await until(() => expect(text()).toContain("10:30–11:30"));
    expect(await bookings.queries.about(as(1, 1), { about: "client:4" })).toMatchObject([
      { title: "Soukromá lekce", time: "10:30", bookedBy: 3, about: "client:4" },
    ]);
  });

  it("shows the week, opens a booking and cancels it", async () => {
    const { mount, bookings, as } = setup();
    const hall = await bookings.commands.saveResource(as(1, 1), { name: "Sál" });
    await bookings.commands.book(as(3, 1), { resourceId: hall.id, date: nextMonday, time: "17:00", durationMinutes: 60, title: "Agility A" });
    mount("/bookings", 3);
    await click(await until(() => button("Další týden")));
    const event = await until(() => {
      const found = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("Agility A"));
      expect(found).toBeDefined();
      return found!;
    });
    await click(event);
    await until(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Potvrzená"));
    await click(button("Zrušit rezervaci"));
    await click(await until(() => button("Zrušit rezervaci", document.querySelector('[role="dialog"]')!)));
    await until(async () => expect((await bookings.queries.schedule(as(1, 1), { from: nextMonday, to: nextMonday })).bookings).toEqual([]));
    await until(() => expect(text()).not.toContain("Agility A"));
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [bookingsWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
