import { button, byLabel, click, mountWeb, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { todayIso } from "@hakeee/ui";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { timeContract } from "./contract.js";
import { createTimeServer } from "./server.js";
import { formatMinutes, parseDuration, timeWeb } from "./web.js";

const clientsContract = defineContract({ id: "clients", version: 1, pages: { detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } } });
const clients = webModule({ contract: clientsContract, requires: [timeContract] });
const clientsWeb = clients.define({
  pages: {
    detail: ({ params }: PageProps<typeof clientsContract.pages.detail>) => (
      <clients.Component of={timeContract.components.RecordTime} about={`client:${params.id}`} />
    ),
  },
});

// User 1 manages everyone's time.
const access = (caller: { userId: number }, action: string) => action !== "time:manageAll" || caller.userId === 1;
const authorize = async (caller: { userId: number }, action: string) => access(caller, action);

afterEach(unmountWeb);

function setup() {
  const t = createTestHost([createTimeServer({ access: { client: () => true } })], { authorize: authorize as never });
  const time = t.host.client(timeContract);
  const mount = (path: string, userId = 1) => mountWeb(t, { serve: [timeContract], modules: [clientsWeb, timeWeb], path, language: "cs", userId, access });
  return { ...t, time, mount };
}
const text = () => document.body.textContent ?? "";

describe("time web", () => {
  it("reads durations people write", () => {
    expect(["1:30", "1,5", "1.5h", "90m", "90 min", "2", "0", "25", "abc", "1:75"].map(parseDuration)).toEqual([
      90,
      90,
      90,
      90,
      90,
      120,
      null,
      null,
      null,
      null,
    ]);
    expect(formatMinutes(65)).toBe("1:05");
  });

  it("logs time on a record and runs the timer there", async () => {
    const { mount, time, as } = setup();
    await time.commands.log(as(1, 1), { date: todayIso(), minutes: 30, about: "client:4", note: "Call" });
    mount("/clients/4", 3);
    await until(() => expect(text()).toContain("Call"));
    await type(byLabel("Doba"), "nonsense");
    await click(button("Přidat"));
    await until(() => expect(text()).toContain("Napište čas jako 1:30, 1,5 nebo 90m."));
    await type(byLabel("Doba"), "1:15");
    await type(byLabel("Poznámka"), "Lesson");
    await click(button("Přidat"));
    await until(() => expect(text()).toContain("Celkem 1:45"));
    expect((await time.queries.entries(as(3, 1), { from: todayIso(), to: todayIso() })).map((e) => [e.minutes, e.note])).toEqual([[75, "Lesson"]]);

    await click(button("Spustit stopky"));
    await until(() => expect(document.querySelector('[role="timer"]')).not.toBeNull());
    expect(await time.queries.timer(as(3, 1), {})).toMatchObject({ about: "client:4" });
    await click(button("Zastavit"));
    await until(() => expect(button("Spustit stopky")).toBeTruthy());
    expect(await time.queries.timer(as(3, 1), {})).toBeNull();
  });

  it("shows the week, and the team's totals to managers only", async () => {
    const { mount, time, as } = setup();
    await time.commands.log(as(3, 1), { date: todayIso(), minutes: 60, billable: true });
    await time.commands.log(as(4, 1), { date: todayIso(), minutes: 45 });
    mount("/time", 3);
    await until(() => expect(text()).toContain("1:00"));
    expect(() => button("Stáhnout CSV")).toThrow();
    unmountWeb();
    mount("/time", 1);
    await until(() => expect(document.querySelector('section[aria-label="Tým"] tbody')?.textContent).toContain("0:45"));
    expect(button("Stáhnout CSV")).toBeTruthy();
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [timeWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
